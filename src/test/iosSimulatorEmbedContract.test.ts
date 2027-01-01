import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildOmniEmuEmbedUrl,
  IOSSIM_API_PROTOCOL,
  IosSimulatorClient,
  OMNIEMU_MAX_MESSAGE_BYTES,
  validateSimulatorPreviewUrl,
} from "../core/simulator";

const origin = "http://127.0.0.1:4280";
const clients: IosSimulatorClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
});

function setup(version = 1) {
  const host = new EventTarget();
  const sent: Array<Record<string, unknown>> = [];
  const target = {
    postMessage(msg: Record<string, unknown>, targetOrigin: string) {
      expect(targetOrigin).toBe(origin);
      sent.push(msg);
      const data =
        msg.command === "handshake"
          ? { protocol: IOSSIM_API_PROTOCOL, protocolVersion: 1, activeDeviceId: "device-2", deviceIds: ["device-1", "device-2"] }
          : msg.command === "device.list"
            ? [{ id: "device-1" }, { id: "device-2" }]
            : {};
      queueMicrotask(() => {
        const event = new MessageEvent("message", {
          origin,
          data: {
            protocol: IOSSIM_API_PROTOCOL,
            protocolVersion: version,
            id: msg.id,
            ok: true,
            status: "ok",
            data,
            ...(msg.command === "device.list" ? { activeDeviceId: "device-2" } : {}),
          },
        });
        host.dispatchEvent(event);
      });
    },
  } as unknown as Window;
  const client = new IosSimulatorClient({
    getTargetWindow: () => target,
    targetOrigin: origin,
    hostWindow: host as unknown as Window,
    requestTimeoutMs: 200,
  });
  clients.push(client);
  return { client, sent };
}

describe("OmniEmu v1.0.0 embedded host contract", () => {
  it("retains the active device and supports the optional handshake", async () => {
    const { client, sent } = setup();
    await expect(client.connect()).resolves.toHaveLength(2);
    expect(client.getActiveDeviceId()).toBe("device-2");
    await expect(client.handshake()).resolves.toEqual({
      protocol: IOSSIM_API_PROTOCOL,
      protocolVersion: 1,
      activeDeviceId: "device-2",
      deviceIds: ["device-1", "device-2"],
    });
    expect(sent[0]).toEqual({ protocol: IOSSIM_API_PROTOCOL, id: expect.any(String), command: "device.list" });
    expect(String(sent[0]?.id).length).toBeGreaterThan(0);
    expect(String(sent[0]?.id).length).toBeLessThanOrEqual(128);
  });

  it("rejects incompatible numeric protocol versions", async () => {
    const { client } = setup(2);
    await expect(client.connect()).rejects.toMatchObject({ code: "protocol_mismatch" });
  });

  it("rejects oversized requests before sending them using UTF-8 byte length", async () => {
    const { client, sent } = setup();
    await expect(
      client.captureScreenshot("device-1", "é".repeat(OMNIEMU_MAX_MESSAGE_BYTES / 2))
    ).rejects.toMatchObject({ code: "command_failed" });
    expect(sent).toHaveLength(0);
  });

  it("matches OmniEmu preview URL restrictions and forces simulator embed mode", () => {
    const url = new URL("http://localhost:3000");
    url.username = "user";
    url.password = "pass";
    expect(validateSimulatorPreviewUrl(url.toString()).allowed).toBe(false);
    expect(validateSimulatorPreviewUrl("https://.vercel.app/").allowed).toBe(false);
    const embed = new URL(buildOmniEmuEmbedUrl(origin + "/?machine=other", { presetId: "iphone-15" }));
    expect(embed.searchParams.get("machine")).toBe("iossim");
    expect(embed.searchParams.get("preset")).toBe("iphone-15");
  });

  it("explains the required OmniEmu version when the host is unreachable", async () => {
    const postMessage = vi.fn();
    const client = new IosSimulatorClient({
      getTargetWindow: () => ({ postMessage }) as unknown as Window,
      targetOrigin: origin,
      hostWindow: new EventTarget() as unknown as Window,
      requestTimeoutMs: 20,
    });
    clients.push(client);
    await expect(client.connect()).rejects.toMatchObject({
      code: "unreachable",
      details: expect.stringContaining("OmniEmu v1.0.0 (OmniEmu PR #9)"),
    });
  });
});
