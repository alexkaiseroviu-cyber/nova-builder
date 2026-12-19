import { describe, expect, it } from "vitest";
import { assertSafeExternalUrl } from "../../gateway/ssrfGuard.js";
import { NovaProviderError } from "../core/ai/contracts";

const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
const privateDns = async () => [{ address: "10.0.0.42", family: 4 }];

describe("Generic HTTP SSRF & network safety guard", () => {
  it("allows valid public HTTPS endpoints", async () => {
    const parsed = await assertSafeExternalUrl(
      "https://api.example.com/v1/chat",
      "generic-http",
      { dnsLookup: publicDns, gatewayHost: "127.0.0.1", gatewayPort: 8787 }
    );
    expect(parsed.hostname).toBe("api.example.com");
  });

  it("blocks non-HTTPS schemes by default and embedded credentials", async () => {
    await expect(
      assertSafeExternalUrl("http://api.example.com/v1", "generic-http", {
        dnsLookup: publicDns,
      })
    ).rejects.toThrow(NovaProviderError);

    await expect(
      assertSafeExternalUrl("file:///etc/passwd", "generic-http", {
        dnsLookup: publicDns,
      })
    ).rejects.toThrow(NovaProviderError);

    await expect(
      assertSafeExternalUrl("https://user:pass@api.example.com/v1", "generic-http", {
        dnsLookup: publicDns,
      })
    ).rejects.toThrow(NovaProviderError);
  });

  it("blocks loopback, RFC1918 private IPs, cloud metadata, IPv6 private, and gateway recursion", async () => {
    const blockedUrls = [
      "https://localhost/v1",
      "https://127.0.0.1:8787/api/ai/generate",
      "https://10.0.0.5/v1",
      "https://172.16.0.10/v1",
      "https://192.168.1.1/v1",
      "https://169.254.169.254/latest/meta-data/",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://[::1]/v1",
      "https://[fd00::1]/v1",
      "https://[fe80::1]/v1",
      "https://[::ffff:127.0.0.1]/v1",
    ];

    for (const url of blockedUrls) {
      await expect(
        assertSafeExternalUrl(url, "generic-http", {
          allowHttp: true,
          gatewayHost: "127.0.0.1",
          gatewayPort: 8787,
          dnsLookup: publicDns,
        })
      ).rejects.toThrow(NovaProviderError);
    }
  });

  it("blocks DNS rebinding to private IP addresses", async () => {
    await expect(
      assertSafeExternalUrl("https://rebind.attacker.test/v1", "generic-http", {
        dnsLookup: privateDns,
      })
    ).rejects.toThrow(/blocked private\/loopback/i);
  });
});
