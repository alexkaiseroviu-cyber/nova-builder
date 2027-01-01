import { describe, expect, it, vi, afterEach } from "vitest";
import {
  buildOmniEmuEmbedUrl,
  DEFAULT_OMNIEMU_URL,
  IOSSIM_API_PROTOCOL,
  IosSimulatorClient,
  IosSimulatorError,
  OMNIEMU_URL_STORAGE_KEY,
  persistOmniEmuUrl,
  resolveInitialOmniEmuUrl,
  validateSimulatorPreviewUrl,
  validateSimulatorUrl,
} from "../core/simulator";

class FakeHostWindow {
  private listeners = new Set<(event: MessageEvent) => void>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type === "message" && typeof listener === "function") {
      this.listeners.add(listener as (event: MessageEvent) => void);
    }
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type === "message" && typeof listener === "function") {
      this.listeners.delete(listener as (event: MessageEvent) => void);
    }
  }

  dispatchMessage(origin: string, data: unknown): void {
    const event = { origin, data } as MessageEvent;
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  listenerCount(): number {
    return this.listeners.size;
  }
}

describe("iOS Simulator config & allowlist helpers", () => {
  it("resolves default, env, and persisted OmniEmu URLs safely", () => {
    expect(resolveInitialOmniEmuUrl(null, undefined)).toBe(DEFAULT_OMNIEMU_URL);
    expect(resolveInitialOmniEmuUrl(null, "https://omniemu-pr-8.vercel.app")).toBe(
      "https://omniemu-pr-8.vercel.app/"
    );

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };

    persistOmniEmuUrl("http://localhost:8080", storage);
    expect(store.get(OMNIEMU_URL_STORAGE_KEY)).toBe("http://localhost:8080");
    expect(resolveInitialOmniEmuUrl(storage, "https://omniemu-pr-8.vercel.app")).toBe(
      "http://localhost:8080/"
    );

    // Invalid stored URL falls back to env/default
    store.set(OMNIEMU_URL_STORAGE_KEY, "javascript:alert(1)");
    expect(resolveInitialOmniEmuUrl(storage, undefined)).toBe(DEFAULT_OMNIEMU_URL);
  });

  it("validates OmniEmu host URLs", () => {
    expect(validateSimulatorUrl("https://omniemu.vercel.app")).toMatchObject({
      valid: true,
      origin: "https://omniemu.vercel.app",
    });
    expect(validateSimulatorUrl("http://127.0.0.1:8080")).toMatchObject({
      valid: true,
      origin: "http://127.0.0.1:8080",
    });
    expect(validateSimulatorUrl("javascript:alert(1)").valid).toBe(false);
    expect(validateSimulatorUrl("file:///etc/passwd").valid).toBe(false);
    expect(validateSimulatorUrl("").valid).toBe(false);
    expect(validateSimulatorUrl("not a url").valid).toBe(false);
  });

  it("enforces OmniEmu preview URL allowlist", () => {
    expect(validateSimulatorPreviewUrl("http://127.0.0.1:8787/preview").allowed).toBe(true);
    expect(validateSimulatorPreviewUrl("http://localhost:5173").allowed).toBe(true);
    expect(validateSimulatorPreviewUrl("https://my-app-preview.vercel.app").allowed).toBe(true);
    expect(validateSimulatorPreviewUrl("https://demo.omniemu.app").allowed).toBe(true);

    // Disallowed external origins
    const blocked = validateSimulatorPreviewUrl("https://evil.example.org/app");
    expect(blocked.allowed).toBe(false);
    expect(blocked.error).toContain("outside the OmniEmu allowlist");

    // Insecure http on vercel.app is rejected
    expect(validateSimulatorPreviewUrl("http://my-app.vercel.app").allowed).toBe(false);

    // Non-http(s) protocol is rejected
    expect(validateSimulatorPreviewUrl("javascript:alert(1)").allowed).toBe(false);

    // Explicit allowlist allows a specific origin
    expect(
      validateSimulatorPreviewUrl("https://staging.novabuilder.dev/app", [
        "https://staging.novabuilder.dev",
      ]).allowed
    ).toBe(true);
  });

  it("builds embed URLs without clobbering existing query params", () => {
    const built = buildOmniEmuEmbedUrl("http://localhost:8080/?foo=1", {
      presetId: "iphone-15-pro",
      nonce: 2,
    });
    const parsed = new URL(built);
    expect(parsed.searchParams.get("foo")).toBe("1");
    expect(parsed.searchParams.get("machine")).toBe("iossim");
    expect(parsed.searchParams.get("preset")).toBe("iphone-15-pro");
    expect(parsed.searchParams.get("__nova_sim_r")).toBe("2");
  });
});

describe("IosSimulatorClient (omniemu-iossim-v1 postMessage protocol)", () => {
  const activeClients: IosSimulatorClient[] = [];

  afterEach(() => {
    while (activeClients.length > 0) {
      activeClients.pop()?.dispose();
    }
    vi.useRealTimers();
  });

  function createHarness(options?: {
    targetOrigin?: string;
    timeoutMs?: number;
    responder?: (envelope: Record<string, unknown>, host: FakeHostWindow) => void;
    onOriginRejected?: (received: string, expected: string) => void;
  }) {
    const targetOrigin = options?.targetOrigin ?? "https://omniemu.vercel.app";
    const host = new FakeHostWindow();
    const posted: Array<{ data: Record<string, unknown>; origin: string }> = [];

    const targetWin = {
      postMessage: (data: Record<string, unknown>, origin: string) => {
        posted.push({ data, origin });
        options?.responder?.(data, host);
      },
    } as unknown as Window;

    const client = new IosSimulatorClient({
      getTargetWindow: () => targetWin,
      targetOrigin,
      requestTimeoutMs: options?.timeoutMs ?? 200,
      hostWindow: host as unknown as Window,
      onOriginRejected: options?.onOriginRejected,
    });
    activeClients.push(client);
    return { client, host, posted, targetOrigin };
  }

  it("sends typed commands with omniemu-iossim-v1 envelope and resolves responses", async () => {
    const { client, posted, targetOrigin } = createHarness({
      responder: (env, host) => {
        if (env.command === "device.list") {
          host.dispatchMessage(targetOrigin, {
            protocol: IOSSIM_API_PROTOCOL,
            id: env.id,
            ok: true,
            status: "ok",
            simulationMode: "ios-simulation",
            data: [
              {
                id: "ios-1",
                name: "iPhone 15 Pro",
                profile: {
                  presetId: "iphone-15-pro",
                  modelName: "iPhone 15 Pro",
                  logicalWidthPt: 393,
                  logicalHeightPt: 852,
                  scaleFactor: 3,
                },
                lifecycleState: "unlocked",
                orientation: "portrait",
              },
            ],
          });
        } else if (env.command === "app.mountPreviewUrl") {
          host.dispatchMessage(targetOrigin, {
            protocol: IOSSIM_API_PROTOCOL,
            id: env.id,
            ok: true,
            status: "ok",
            data: {
              manifest: {
                bundleId: "com.omniemu.preview-127-0-0-1",
                displayName: env.displayName,
                version: "1.0.0",
                entry: { kind: "preview-url", url: env.url },
              },
            },
          });
        } else if (env.command === "device.setOrientation") {
          host.dispatchMessage(targetOrigin, {
            protocol: IOSSIM_API_PROTOCOL,
            id: env.id,
            ok: true,
            status: "ok",
            data: { id: env.deviceId, orientation: env.orientation },
          });
        } else if (env.command === "display.screenshot") {
          host.dispatchMessage(targetOrigin, {
            protocol: IOSSIM_API_PROTOCOL,
            id: env.id,
            ok: true,
            status: "ok",
            data: {
              id: "shot-1",
              capturedAt: 1700000000000,
              dataUrl: "data:image/png;base64,iVBORw0KGgo=",
              label: env.label,
            },
          });
        }
      },
    });

    const devices = await client.connect();
    expect(devices).toHaveLength(1);
    expect(devices[0]?.id).toBe("ios-1");
    expect(posted[0]?.origin).toBe(targetOrigin);
    expect(posted[0]?.data.protocol).toBe(IOSSIM_API_PROTOCOL);

    const mounted = await client.mountPreviewUrl("ios-1", "http://127.0.0.1:8787/", {
      displayName: "My NOVA App",
    });
    expect(mounted.manifest.bundleId).toBe("com.omniemu.preview-127-0-0-1");

    const rotated = await client.setOrientation("ios-1", "landscape-left");
    expect(rotated.orientation).toBe("landscape-left");

    const shot = await client.captureScreenshot("ios-1", "After rotate");
    expect(shot.dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it("ignores messages from unexpected origins and reports origin rejection", async () => {
    const onOriginRejected = vi.fn();
    const { client } = createHarness({
      timeoutMs: 60,
      onOriginRejected,
      responder: (env, host) => {
        host.dispatchMessage("https://evil.example.org", {
          protocol: IOSSIM_API_PROTOCOL,
          id: env.id,
          ok: true,
          data: [],
        });
      },
    });

    await expect(client.connect()).rejects.toMatchObject({
      code: "unreachable",
    });
    expect(onOriginRejected).toHaveBeenCalledWith(
      "https://evil.example.org",
      "https://omniemu.vercel.app"
    );
  });

  it("rejects with protocol_mismatch when OmniEmu responds with a different protocol version", async () => {
    const { client, targetOrigin } = createHarness({
      responder: (env, host) => {
        host.dispatchMessage(targetOrigin, {
          protocol: "omniemu-iossim-v99",
          id: env.id,
          ok: true,
          data: [],
        });
      },
    });

    await expect(client.connect()).rejects.toBeInstanceOf(IosSimulatorError);
    await expect(client.connect()).rejects.toMatchObject({
      code: "protocol_mismatch",
    });
  });

  it("rejects with unreachable on timeout when OmniEmu does not respond", async () => {
    const { client } = createHarness({ timeoutMs: 40 });
    await expect(client.connect()).rejects.toMatchObject({
      code: "unreachable",
    });
  });

  it("rejects non-allowlisted preview URLs before posting to OmniEmu", async () => {
    const { client, posted } = createHarness();
    await expect(
      client.mountPreviewUrl("ios-1", "https://evil.example.org/phish")
    ).rejects.toMatchObject({
      code: "url_not_allowlisted",
    });
    expect(posted).toHaveLength(0);
  });

  it("cleans up listeners and rejects in-flight calls on dispose()", async () => {
    const { client, host } = createHarness({ timeoutMs: 5000 });
    expect(host.listenerCount()).toBe(1);
    const pending = client.connect();
    client.dispose();
    expect(host.listenerCount()).toBe(0);
    await expect(pending).rejects.toMatchObject({ code: "disposed" });
  });
});
