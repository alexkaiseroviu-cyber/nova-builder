import { NOVA_PLUGIN_SDK_VERSION } from "../contracts";
import { redactSensitiveText } from "../redaction";
import {
  PluginCancelledError,
  PluginSandboxError,
  PluginTimeoutError,
} from "./pluginRuntimeErrors";

export type SandboxRpcHandler = (
  method: string,
  args: Record<string, unknown>
) => Promise<unknown>;

export interface SandboxExecutionOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface PluginSandboxInstance {
  readonly pluginId: string;
  readonly transport: "web-worker" | "node-vm";
  initialize(entryCode: string, options: SandboxExecutionOptions): Promise<{
    registeredCommands: string[];
    subscribedEvents: string[];
  }>;
  invokeCommand(
    handlerName: string,
    payload: Record<string, unknown>,
    options: SandboxExecutionOptions
  ): Promise<unknown>;
  deliverEvent(
    eventName: string,
    envelope: Record<string, unknown>,
    options: SandboxExecutionOptions
  ): Promise<void>;
  terminate(): void;
}

/**
 * Hardened Web Worker bootstrap script executed inside a dedicated browser Worker.
 * Shadows dangerous globals so untrusted plugin code cannot access network,
 * storage, DOM, or host memory directly; all host interactions go via postMessage RPC.
 */
function buildWorkerBootstrapSource(): string {
  return `"use strict";
// NOVA plugin worker bootstrap.
// The worker global is locked down BEFORE plugin code executes, so constructor
// chain escapes only reach disabled intrinsics. Host interaction uses a captured
// postMessage reference exposed only through the frozen nova bridge.
const hostPost = self.postMessage.bind(self);
const PristineFunction = Function;
const pendingRpc = new Map();
let rpcSeq = 0;
const commands = new Map();
const eventHandlers = new Map();
let pluginExports = {};

function callHost(method, args) {
  return new Promise((resolve, reject) => {
    const callId = ++rpcSeq;
    pendingRpc.set(callId, { resolve, reject });
    hostPost({ type: "rpc", callId, method, args: args || {} });
  });
}

function createNovaBridge(pluginId, sdkVersion) {
  return Object.freeze({
    pluginId,
    sdkVersion,
    log: (level, message, data) => callHost("log", { level, message, data }),
    workspace: Object.freeze({
      getMetadata: () => callHost("workspace.metadata.read", {}),
      createFile: (path, content) => callHost("workspace.files.create", { path, content }),
      modifyFile: (path, content) => callHost("workspace.files.modify", { path, content }),
    }),
    storage: Object.freeze({
      get: (key) => callHost("storage.get", { key }),
      set: (key, value) => callHost("storage.set", { key, value }),
      delete: (key) => callHost("storage.delete", { key }),
      listKeys: () => callHost("storage.listKeys", {}),
    }),
    network: Object.freeze({
      fetch: (url, options) => callHost("network.https.fetch", { url, ...(options || {}) }),
    }),
    ai: Object.freeze({
      listModels: () => callHost("ai.models.read", {}),
      generate: (prompt) => callHost("ai.generation.request", { prompt }),
    }),
    ui: Object.freeze({
      register: (contribution) => callHost("ui.register", contribution),
    }),
    registerCommand: (id, fn) => {
      if (typeof id !== "string" || typeof fn !== "function") {
        throw new Error("registerCommand requires (id, fn).");
      }
      commands.set(id, fn);
    },
    onEvent: async (event, fn) => {
      if (typeof event !== "string" || typeof fn !== "function") {
        throw new Error("onEvent requires (event, fn).");
      }
      await callHost("events.subscribe", { event });
      const list = eventHandlers.get(event) || [];
      list.push(fn);
      eventHandlers.set(event, list);
    },
  });
}

function denied(name) {
  return function () {
    throw new Error(name + " is disabled inside the NOVA plugin sandbox.");
  };
}

function defineLocked(target, name, value) {
  if (!target) return false;
  try {
    Object.defineProperty(target, name, {
      value: value,
      writable: false,
      enumerable: false,
      configurable: false,
    });
    return true;
  } catch (e) {
    try {
      target[name] = value;
      return true;
    } catch (e2) {
      return false;
    }
  }
}

function lockDownWorkerGlobal() {
  const blockedApis = [
    "fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource",
    "WebTransport", "importScripts", "indexedDB", "caches", "localStorage",
    "sessionStorage", "cookieStore", "BroadcastChannel", "MessageChannel",
    "navigator", "location", "Worker", "SharedWorker", "Notification",
    "FileReader", "FileReaderSync", "createImageBitmap", "postMessage", "close",
    "webkitRequestFileSystem", "webkitResolveLocalFileSystemURL",
  ];
  let proto = self;
  while (proto) {
    for (const name of blockedApis) {
      if (Object.prototype.hasOwnProperty.call(proto, name)) {
        defineLocked(proto, name, undefined);
      }
    }
    proto = Object.getPrototypeOf(proto);
  }
  for (const name of blockedApis) {
    if (name in self) defineLocked(self, name, undefined);
  }

  defineLocked(self, "eval", denied("eval"));

  const functionProtos = [Function.prototype];
  try { functionProtos.push(Object.getPrototypeOf(async function () {})); } catch (e) {}
  try { functionProtos.push(Object.getPrototypeOf(function* () {})); } catch (e) {}
  try { functionProtos.push(Object.getPrototypeOf(async function* () {})); } catch (e) {}
  for (const fp of functionProtos) {
    const desc = Object.getOwnPropertyDescriptor(fp, "constructor");
    if (desc && typeof desc.value === "function") {
      const blocked = denied(desc.value.name || "Function");
      defineLocked(fp, "constructor", blocked);
      if (desc.value.name) defineLocked(self, desc.value.name, blocked);
    }
  }
  defineLocked(self, "Function", denied("Function"));
  if ("WebAssembly" in self) defineLocked(self, "WebAssembly", undefined);
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "rpc-result") {
    const entry = pendingRpc.get(msg.callId);
    if (!entry) return;
    pendingRpc.delete(msg.callId);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || "Host RPC denied"));
    return;
  }

  if (msg.type === "init") {
    try {
      const runner = PristineFunction(
        "nova",
        "exports",
        "module",
        '"use strict";\\n' + msg.code
      );
      lockDownWorkerGlobal();
      const nova = createNovaBridge(msg.pluginId, msg.sdkVersion);
      const exportsObj = {};
      const moduleObj = { exports: exportsObj };
      const ret = runner(nova, exportsObj, moduleObj);
      pluginExports =
        moduleObj.exports && Object.keys(moduleObj.exports).length > 0
          ? moduleObj.exports
          : ret || moduleObj.exports || {};
      if (typeof pluginExports.activate === "function") {
        await pluginExports.activate(nova);
      }
      hostPost({
        type: "response",
        reqId: msg.reqId,
        ok: true,
        result: {
          registeredCommands: Array.from(commands.keys()),
          subscribedEvents: Array.from(eventHandlers.keys()),
        },
      });
    } catch (err) {
      hostPost({
        type: "response",
        reqId: msg.reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === "invoke") {
    try {
      const fn =
        commands.get(msg.handlerName) ||
        (pluginExports.commands && pluginExports.commands[msg.handlerName]) ||
        pluginExports[msg.handlerName];
      if (typeof fn !== "function") {
        throw new Error('Command handler "' + msg.handlerName + '" is not registered.');
      }
      const result = await fn(msg.payload || {});
      hostPost({ type: "response", reqId: msg.reqId, ok: true, result });
    } catch (err) {
      hostPost({
        type: "response",
        reqId: msg.reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === "event") {
    try {
      const list = eventHandlers.get(msg.eventName) || [];
      for (const fn of list) {
        await fn(msg.envelope);
      }
      hostPost({ type: "response", reqId: msg.reqId, ok: true, result: null });
    } catch (err) {
      hostPost({
        type: "response",
        reqId: msg.reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
`;
}

class WebWorkerSandbox implements PluginSandboxInstance {
  public readonly transport = "web-worker" as const;
  private worker: Worker | null = null;
  private blobUrl: string | null = null;
  private reqSeq = 0;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  constructor(
    public readonly pluginId: string,
    private readonly rpcHandler: SandboxRpcHandler
  ) {}

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const blob = new Blob([buildWorkerBootstrapSource()], {
      type: "application/javascript",
    });
    this.blobUrl = URL.createObjectURL(blob);
    const worker = new Worker(this.blobUrl, { type: "classic" });
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as Record<string, unknown>;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "rpc") {
        const callId = Number(msg.callId);
        const method = String(msg.method ?? "");
        const args = (msg.args ?? {}) as Record<string, unknown>;
        void this.rpcHandler(method, args)
          .then((result) => {
            worker.postMessage({ type: "rpc-result", callId, ok: true, result });
          })
          .catch((err: unknown) => {
            const message = redactSensitiveText(
              err instanceof Error ? err.message : String(err)
            );
            worker.postMessage({ type: "rpc-result", callId, ok: false, error: message });
          });
        return;
      }
      if (msg.type === "response") {
        const reqId = Number(msg.reqId);
        const entry = this.pending.get(reqId);
        if (!entry) return;
        this.pending.delete(reqId);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(
            new PluginSandboxError(
              this.pluginId,
              redactSensitiveText(String(msg.error ?? "Sandbox execution failed"))
            )
          );
        }
      }
    };
    worker.onerror = (err: ErrorEvent) => {
      for (const entry of this.pending.values()) {
        entry.reject(
          new PluginSandboxError(
            this.pluginId,
            redactSensitiveText(err.message || "Worker error")
          )
        );
      }
      this.pending.clear();
    };
    this.worker = worker;
    return worker;
  }

  private sendRequest(
    payload: Record<string, unknown>,
    options: SandboxExecutionOptions
  ): Promise<unknown> {
    if (options.signal?.aborted) {
      return Promise.reject(new PluginCancelledError(this.pluginId));
    }
    const worker = this.ensureWorker();
    const reqId = ++this.reqSeq;

    return new Promise<unknown>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        this.pending.delete(reqId);
        cleanup();
        this.terminate();
        reject(new PluginCancelledError(this.pluginId));
      };
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        cleanup();
        this.terminate();
        reject(new PluginTimeoutError(this.pluginId, options.timeoutMs));
      }, options.timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(reqId, {
        resolve: (val) => {
          cleanup();
          resolve(val);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });
      worker.postMessage({ ...payload, reqId });
    });
  }

  public async initialize(
    entryCode: string,
    options: SandboxExecutionOptions
  ): Promise<{ registeredCommands: string[]; subscribedEvents: string[] }> {
    const res = (await this.sendRequest(
      {
        type: "init",
        pluginId: this.pluginId,
        sdkVersion: NOVA_PLUGIN_SDK_VERSION,
        code: entryCode,
      },
      options
    )) as { registeredCommands: string[]; subscribedEvents: string[] };
    return res;
  }

  public invokeCommand(
    handlerName: string,
    payload: Record<string, unknown>,
    options: SandboxExecutionOptions
  ): Promise<unknown> {
    return this.sendRequest(
      { type: "invoke", handlerName, payload },
      options
    );
  }

  public async deliverEvent(
    eventName: string,
    envelope: Record<string, unknown>,
    options: SandboxExecutionOptions
  ): Promise<void> {
    await this.sendRequest({ type: "event", eventName, envelope }, options);
  }

  public terminate(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
    for (const entry of this.pending.values()) {
      entry.reject(new PluginCancelledError(this.pluginId, "Sandbox terminated."));
    }
    this.pending.clear();
  }
}

interface NodeVmScriptLike {
  runInContext(context: unknown, options?: { timeout?: number }): unknown;
}

interface NodeVmModuleLike {
  createContext(
    sandbox: Record<string, unknown>,
    options?: {
      name?: string;
      codeGeneration?: { strings?: boolean; wasm?: boolean };
    }
  ): Record<string, unknown>;
  Script: new (code: string, options?: { filename?: string }) => NodeVmScriptLike;
}

/**
 * Isolated V8 VM context sandbox for Node/Vitest environments where browser
 * Web Workers are unavailable. Disables string codegen (eval/Function) and
 * wasm, omits all Node/DOM/host globals, and enforces V8 CPU timeouts.
 */
class NodeVmSandbox implements PluginSandboxInstance {
  public readonly transport = "node-vm" as const;
  private vmModule: NodeVmModuleLike | null = null;
  private context: Record<string, unknown> | null = null;
  private readonly commands = new Map<string, (payload: unknown) => unknown>();
  private readonly eventHandlers = new Map<string, ((env: unknown) => unknown)[]>();
  private pluginExports: Record<string, unknown> = {};
  private terminated = false;

  constructor(
    public readonly pluginId: string,
    private readonly rpcHandler: SandboxRpcHandler
  ) {}

  private async loadVm(): Promise<NodeVmModuleLike> {
    if (this.vmModule) return this.vmModule;
    const spec = "node:" + "vm";
    const mod = (await import(/* @vite-ignore */ spec)) as NodeVmModuleLike;
    this.vmModule = mod;
    return mod;
  }

  private createNovaBridge(): Record<string, unknown> {
    const rpc = (method: string, args: Record<string, unknown>) =>
      this.rpcHandler(method, args);
    return Object.freeze({
      pluginId: this.pluginId,
      sdkVersion: NOVA_PLUGIN_SDK_VERSION,
      log: (level: string, message: string, data?: unknown) =>
        rpc("log", { level, message, data }),
      workspace: Object.freeze({
        getMetadata: () => rpc("workspace.metadata.read", {}),
        createFile: (path: string, content: string) =>
          rpc("workspace.files.create", { path, content }),
        modifyFile: (path: string, content: string) =>
          rpc("workspace.files.modify", { path, content }),
      }),
      storage: Object.freeze({
        get: (key: string) => rpc("storage.get", { key }),
        set: (key: string, value: string) => rpc("storage.set", { key, value }),
        delete: (key: string) => rpc("storage.delete", { key }),
        listKeys: () => rpc("storage.listKeys", {}),
      }),
      network: Object.freeze({
        fetch: (url: string, options?: Record<string, unknown>) =>
          rpc("network.https.fetch", { url, ...(options ?? {}) }),
      }),
      ai: Object.freeze({
        listModels: () => rpc("ai.models.read", {}),
        generate: (prompt: string) => rpc("ai.generation.request", { prompt }),
      }),
      ui: Object.freeze({
        register: (contribution: Record<string, unknown>) =>
          rpc("ui.register", contribution),
      }),
      registerCommand: (id: string, fn: (payload: unknown) => unknown) => {
        if (typeof id !== "string" || typeof fn !== "function") {
          throw new Error("registerCommand requires (id, fn).");
        }
        this.commands.set(id, fn);
      },
      onEvent: async (event: string, fn: (env: unknown) => unknown) => {
        if (typeof event !== "string" || typeof fn !== "function") {
          throw new Error("onEvent requires (event, fn).");
        }
        await rpc("events.subscribe", { event });
        const list = this.eventHandlers.get(event) ?? [];
        list.push(fn);
        this.eventHandlers.set(event, list);
      },
    });
  }

  private async raceTimeout<T>(
    promise: Promise<T>,
    options: SandboxExecutionOptions
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw new PluginCancelledError(this.pluginId);
    }
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        this.terminate();
        reject(new PluginCancelledError(this.pluginId));
      };
      const timer = setTimeout(() => {
        cleanup();
        this.terminate();
        reject(new PluginTimeoutError(this.pluginId, options.timeoutMs));
      }, options.timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (err: unknown) => {
          cleanup();
          reject(err);
        }
      );
    });
  }

  public async initialize(
    entryCode: string,
    options: SandboxExecutionOptions
  ): Promise<{ registeredCommands: string[]; subscribedEvents: string[] }> {
    if (options.signal?.aborted) {
      throw new PluginCancelledError(this.pluginId);
    }
    this.terminated = false;
    this.commands.clear();
    this.eventHandlers.clear();

    const vm = await this.loadVm();
    const nova = this.createNovaBridge();
    const exportsObj: Record<string, unknown> = {};
    const moduleObj = { exports: exportsObj };

    // Null-prototype isolated global object — no process, require, fetch, window, document, localStorage, fs
    const sandboxGlobals = Object.create(null) as Record<string, unknown>;
    sandboxGlobals.nova = nova;
    sandboxGlobals.exports = exportsObj;
    sandboxGlobals.module = moduleObj;
    sandboxGlobals.URL = URL;
    sandboxGlobals.URLSearchParams = URLSearchParams;
    sandboxGlobals.TextEncoder = TextEncoder;
    sandboxGlobals.TextDecoder = TextDecoder;

    this.context = vm.createContext(sandboxGlobals, {
      name: `nova-plugin:${this.pluginId}`,
      codeGeneration: { strings: false, wasm: false },
    });

    try {
      const wrapped = `"use strict";\n(function(nova, exports, module) {\n${entryCode}\n})(nova, exports, module);`;
      const script = new vm.Script(wrapped, {
        filename: `plugin:${this.pluginId}/entry.js`,
      });
      script.runInContext(this.context, { timeout: options.timeoutMs });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Script execution timed out/i.test(msg)) {
        this.terminate();
        throw new PluginTimeoutError(this.pluginId, options.timeoutMs);
      }
      throw new PluginSandboxError(this.pluginId, redactSensitiveText(msg));
    }

    this.pluginExports = (moduleObj.exports ?? {}) as Record<string, unknown>;
    const activateFn = this.pluginExports.activate;
    if (typeof activateFn === "function") {
      await this.raceTimeout(
        Promise.resolve((activateFn as (n: unknown) => unknown)(nova)),
        options
      );
    }

    return {
      registeredCommands: Array.from(this.commands.keys()),
      subscribedEvents: Array.from(this.eventHandlers.keys()),
    };
  }

  public async invokeCommand(
    handlerName: string,
    payload: Record<string, unknown>,
    options: SandboxExecutionOptions
  ): Promise<unknown> {
    if (this.terminated || !this.context) {
      throw new PluginSandboxError(this.pluginId, "Plugin sandbox is not active.");
    }
    const vm = await this.loadVm();
    const commandsMap = this.pluginExports.commands as
      | Record<string, (p: unknown) => unknown>
      | undefined;
    const fn =
      this.commands.get(handlerName) ??
      commandsMap?.[handlerName] ??
      (this.pluginExports[handlerName] as ((p: unknown) => unknown) | undefined);

    if (typeof fn !== "function") {
      throw new PluginSandboxError(
        this.pluginId,
        `Command handler "${handlerName}" is not registered.`
      );
    }

    // Invoke inside VM context so synchronous infinite loops are also caught by V8 timeout
    this.context.__novaInvokeFn = fn;
    this.context.__novaInvokePayload = structuredClone(payload);
    let result: unknown;
    try {
      const script = new vm.Script("__novaInvokeFn(__novaInvokePayload)");
      result = script.runInContext(this.context, { timeout: options.timeoutMs });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Script execution timed out/i.test(msg)) {
        this.terminate();
        throw new PluginTimeoutError(this.pluginId, options.timeoutMs);
      }
      throw err;
    } finally {
      if (this.context) {
        delete this.context.__novaInvokeFn;
        delete this.context.__novaInvokePayload;
      }
    }

    return this.raceTimeout(Promise.resolve(result), options);
  }

  public async deliverEvent(
    eventName: string,
    envelope: Record<string, unknown>,
    options: SandboxExecutionOptions
  ): Promise<void> {
    if (this.terminated || !this.context) return;
    const list = this.eventHandlers.get(eventName) ?? [];
    for (const fn of list) {
      await this.raceTimeout(Promise.resolve(fn(structuredClone(envelope))), options);
    }
  }

  public terminate(): void {
    this.terminated = true;
    this.context = null;
    this.commands.clear();
    this.eventHandlers.clear();
    this.pluginExports = {};
  }
}

export function createPluginSandbox(
  pluginId: string,
  rpcHandler: SandboxRpcHandler,
  preferredTransport?: "web-worker" | "node-vm"
): PluginSandboxInstance {
  if (preferredTransport === "web-worker") {
    return new WebWorkerSandbox(pluginId, rpcHandler);
  }
  if (preferredTransport === "node-vm") {
    return new NodeVmSandbox(pluginId, rpcHandler);
  }
  if (typeof Worker !== "undefined" && typeof Blob !== "undefined") {
    return new WebWorkerSandbox(pluginId, rpcHandler);
  }
  return new NodeVmSandbox(pluginId, rpcHandler);
}
