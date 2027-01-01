/**
 * Typed postMessage client for OmniEmu's omniemu-iossim-v1 External Integration API.
 * Enforces strict origin checks, protocol version validation, request correlation,
 * timeout handling, and preview URL allowlist validation.
 */

import { validateSimulatorPreviewUrl } from "./config";
import {
  IOSSIM_API_PROTOCOL,
  IosSimulatorError,
  type IosConsoleLogEntry,
  type IosDeviceSummary,
  type IosSimulatorHandshake,
  type IosLifecycleAction,
  type IosMountedAppRecord,
  type IosOrientation,
  type IosScreenshotRecord,
  type IosSimulatorApiCommand,
  type IosSimulatorApiResponse,
  type IosSimulatorRequestEnvelope,
} from "./types";

export interface IosSimulatorClientOptions {
  /** Returns the OmniEmu iframe's contentWindow when mounted. */
  getTargetWindow: () => Window | null;
  /** Exact expected origin of the embedded OmniEmu frame (e.g. https://omniemu.vercel.app). */
  targetOrigin: string;
  /** Per-request timeout in ms (default 4000ms). */
  requestTimeoutMs?: number;
  /** Optional host window override for unit testing. */
  hostWindow?: Pick<Window, "addEventListener" | "removeEventListener">;
  /** Optional callback when a message from an unexpected origin is ignored. */
  onOriginRejected?: (receivedOrigin: string, expectedOrigin: string) => void;
}

interface PendingRequest {
  resolve: (value: IosSimulatorApiResponse) => void;
  reject: (err: IosSimulatorError) => void;
  timer: ReturnType<typeof setTimeout>;
  command: string;
}

export const OMNIEMU_MAX_MESSAGE_BYTES = 512 * 1024;
export const OMNIEMU_REQUIREMENT_MESSAGE =
  "Device Preview requires OmniEmu v1.0.0 (OmniEmu PR #9) or later. omniemu.vercel.app will not support it until the OmniEmu iOS Simulator changes are merged and deployed. Until then, load a compatible local build or preview deployment of OmniEmu. Also check that the configured host is running and allows this NOVA BUILDER origin to embed it.";

export class IosSimulatorClient {
  private readonly getTargetWindow: () => Window | null;
  private readonly targetOrigin: string;
  private readonly requestTimeoutMs: number;
  private readonly hostWindow: Pick<Window, "addEventListener" | "removeEventListener"> | null;
  private readonly onOriginRejected?: (receivedOrigin: string, expectedOrigin: string) => void;
  private readonly pending = new Map<string, PendingRequest>();
  private disposed = false;
  private seq = 0;
  private activeDeviceId: string | null = null;

  constructor(options: IosSimulatorClientOptions) {
    this.getTargetWindow = options.getTargetWindow;
    this.targetOrigin = options.targetOrigin;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 4000;
    this.hostWindow =
      options.hostWindow ?? (typeof window !== "undefined" ? window : null);
    this.onOriginRejected = options.onOriginRejected;

    this.hostWindow?.addEventListener("message", this.handleMessage);
  }

  getOrigin(): string {
    return this.targetOrigin;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hostWindow?.removeEventListener("message", this.handleMessage);

    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(
        new IosSimulatorError("disposed", "Simulator client was disposed before receiving a response.")
      );
      this.pending.delete(id);
    }
  }

  private readonly handleMessage = (event: MessageEvent): void => {
    if (this.disposed) return;

    const raw = event.data;
    if (!raw || typeof raw !== "object") return;
    const msg = raw as Record<string, unknown>;

    // Only inspect messages that look like an omniemu-iossim response or carry a pending request id
    const hasPendingId = typeof msg.id === "string" && this.pending.has(msg.id);
    const hasIossimProtocol =
      typeof msg.protocol === "string" && msg.protocol.startsWith("omniemu-iossim-");

    if (!hasPendingId && !hasIossimProtocol) {
      return;
    }

    // Strict origin check
    if (event.origin !== this.targetOrigin) {
      this.onOriginRejected?.(event.origin, this.targetOrigin);
      return;
    }

    const requestId = typeof msg.id === "string" ? msg.id : undefined;
    if (!requestId) {
      return;
    }

    const entry = this.pending.get(requestId);
    if (!entry) {
      return;
    }

    clearTimeout(entry.timer);
    this.pending.delete(requestId);

    // Strict protocol version check
    if (
      msg.protocol !== IOSSIM_API_PROTOCOL ||
      (msg.protocolVersion !== undefined && msg.protocolVersion !== 1)
    ) {
      const received =
        typeof msg.protocol !== "string"
          ? "missing"
          : msg.protocol === IOSSIM_API_PROTOCOL
            ? msg.protocol + " (protocolVersion " + String(msg.protocolVersion) + ")"
            : msg.protocol;
      entry.reject(
        new IosSimulatorError(
          "protocol_mismatch",
          `Protocol version mismatch: expected "${IOSSIM_API_PROTOCOL}", received "${received}".`,
          `Command: ${entry.command}`
        )
      );
      return;
    }

    const response: IosSimulatorApiResponse = {
      protocol: msg.protocol,
      protocolVersion: typeof msg.protocolVersion === "number" ? msg.protocolVersion : undefined,
      activeDeviceId:
        typeof msg.activeDeviceId === "string"
          ? msg.activeDeviceId
          : msg.activeDeviceId === null
            ? null
            : undefined,
      id: requestId,
      ok: Boolean(msg.ok),
      simulationMode: typeof msg.simulationMode === "string" ? msg.simulationMode : undefined,
      status:
        msg.status === "ok" || msg.status === "error" || msg.status === "unsupported"
          ? msg.status
          : msg.ok
            ? "ok"
            : "error",
      data: msg.data,
      error: typeof msg.error === "string" ? msg.error : undefined,
    };

    entry.resolve(response);
  };

  async send<T = unknown>(command: IosSimulatorApiCommand): Promise<T> {
    const response = await this.request(command);
    return response.data as T;
  }

  private async request(command: IosSimulatorApiCommand): Promise<IosSimulatorApiResponse> {
    if (this.disposed) {
      throw new IosSimulatorError("disposed", "Simulator client has been disposed.");
    }

    const targetWin = this.getTargetWindow();
    if (!targetWin) {
      throw new IosSimulatorError(
        "unreachable",
        `OmniEmu simulator frame at ${this.targetOrigin} is not available.`
      );
    }

    const id = `nova-iossim-${++this.seq}-${Date.now().toString(36)}`;
    const envelope: IosSimulatorRequestEnvelope = {
      protocol: IOSSIM_API_PROTOCOL,
      id,
      ...command,
    };

    let size: number;
    try {
      size = new TextEncoder().encode(JSON.stringify(envelope)).byteLength;
    } catch {
      throw new IosSimulatorError("command_failed", "Simulator request must be JSON-compatible.");
    }
    if (size > OMNIEMU_MAX_MESSAGE_BYTES) {
      throw new IosSimulatorError(
        "command_failed",
        "Simulator request exceeds OmniEmu's maximum message size of 512 KiB."
      );
    }

    const response = await new Promise<IosSimulatorApiResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new IosSimulatorError(
            "unreachable",
            `OmniEmu at ${this.targetOrigin} did not respond to "${command.command}" within ${this.requestTimeoutMs}ms.`,
            OMNIEMU_REQUIREMENT_MESSAGE
          )
        );
      }, this.requestTimeoutMs);

      this.pending.set(id, {
        resolve,
        reject,
        timer,
        command: command.command,
      });

      try {
        targetWin.postMessage(envelope, this.targetOrigin);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          new IosSimulatorError(
            "unreachable",
            `Failed to post "${command.command}" to OmniEmu at ${this.targetOrigin}.`,
            err instanceof Error ? err.message : String(err)
          )
        );
      }
    });

    if (response.status === "unsupported") {
      throw new IosSimulatorError(
        "unsupported",
        response.error ?? `Command "${command.command}" is unsupported by this simulator host.`
      );
    }

    if (!response.ok) {
      const errMsg = response.error ?? `Simulator command "${command.command}" failed.`;
      const isAllowlistErr = /allowlist|blocked protocol|origin.*not in/i.test(errMsg);
      throw new IosSimulatorError(
        isAllowlistErr ? "url_not_allowlisted" : "command_failed",
        errMsg
      );
    }

    return response;
  }

  /** Handshakes with OmniEmu over omniemu-iossim-v1 and lists available virtual iOS devices. */
  async connect(): Promise<IosDeviceSummary[]> {
    const devices = await this.listDevices();
    return devices;
  }

  async listDevices(): Promise<IosDeviceSummary[]> {
    const response = await this.request({ command: "device.list" });
    this.activeDeviceId = response.activeDeviceId ?? null;
    return Array.isArray(response.data) ? (response.data as IosDeviceSummary[]) : [];
  }

  getActiveDeviceId(): string | null {
    return this.activeDeviceId;
  }

  async handshake(): Promise<IosSimulatorHandshake> {
    return this.send<IosSimulatorHandshake>({ command: "handshake" });
  }

  async getDeviceState(deviceId: string): Promise<IosDeviceSummary> {
    return this.send<IosDeviceSummary>({ command: "device.getState", deviceId });
  }

  async lifecycle(
    deviceId: string,
    action: IosLifecycleAction,
    immediate = true
  ): Promise<IosDeviceSummary> {
    return this.send<IosDeviceSummary>({
      command: "device.lifecycle",
      deviceId,
      action,
      immediate,
    });
  }

  async setOrientation(
    deviceId: string,
    orientation: IosOrientation
  ): Promise<IosDeviceSummary> {
    return this.send<IosDeviceSummary>({
      command: "device.setOrientation",
      deviceId,
      orientation,
    });
  }

  async resetDevice(deviceId: string, clearApps = false): Promise<IosDeviceSummary> {
    return this.send<IosDeviceSummary>({
      command: "device.reset",
      deviceId,
      clearApps,
    });
  }

  /**
   * Validates the preview URL against the OmniEmu allowlist and mounts it
   * inside the virtual iOS device via app.mountPreviewUrl.
   */
  async mountPreviewUrl(
    deviceId: string,
    url: string,
    options?: { displayName?: string; allowedOrigins?: string[] }
  ): Promise<IosMountedAppRecord> {
    const check = validateSimulatorPreviewUrl(url, options?.allowedOrigins);
    if (!check.allowed || !check.normalizedUrl) {
      throw new IosSimulatorError(
        "url_not_allowlisted",
        check.error ?? "Preview URL is not allowed by the OmniEmu sandbox allowlist."
      );
    }

    return this.send<IosMountedAppRecord>({
      command: "app.mountPreviewUrl",
      deviceId,
      url: check.normalizedUrl,
      displayName: options?.displayName,
      allowedOrigins: options?.allowedOrigins,
    });
  }

  async captureScreenshot(
    deviceId: string,
    label?: string
  ): Promise<IosScreenshotRecord> {
    return this.send<IosScreenshotRecord>({
      command: "display.screenshot",
      deviceId,
      label,
    });
  }

  async getLogs(deviceId?: string, limit = 50): Promise<IosConsoleLogEntry[]> {
    const data = await this.send<IosConsoleLogEntry[]>({
      command: "console.getLogs",
      deviceId,
      limit,
    });
    return Array.isArray(data) ? data : [];
  }
}
