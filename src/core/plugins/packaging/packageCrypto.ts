import type { PluginTrustStatus } from "../contracts";
import type { NovaPluginSignature } from "./packageContract";

/**
 * Deterministic canonical JSON serialization with lexicographically sorted keys
 * so SHA-256 digests are reproducible across runtimes.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((v) => canonicalJson(v)).join(",") + "]";
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const entries = keys
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map(
      (k) =>
        JSON.stringify(k) +
        ":" +
        canonicalJson((value as Record<string, unknown>)[k])
    );
  return "{" + entries.join(",") + "}";
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

export interface TrustedPublisherKey {
  keyId: string;
  publisherId: string;
  algorithm: "ECDSA-P256";
  publicKeyJwk: JsonWebKey;
}

export interface SignatureVerificationResult {
  trustStatus: PluginTrustStatus;
  note: string;
}

/**
 * Verifies an optional package signature against explicitly configured trusted
 * publisher keys. Never marks unsigned or unverified-key packages as verified.
 */
export async function verifyPackageSignature(
  packageSha256: string,
  signature: NovaPluginSignature | undefined,
  trustedKeys: readonly TrustedPublisherKey[] = []
): Promise<SignatureVerificationResult> {
  if (!signature) {
    return {
      trustStatus: "unsigned",
      note: "Package is unsigned. Only install plugins from sources you trust.",
    };
  }

  const key = trustedKeys.find(
    (k) => k.keyId === signature.keyId && k.publisherId === signature.publisherId
  );
  if (!key) {
    return {
      trustStatus: "unverified-signature",
      note: `Signed by key "${signature.keyId}" (${signature.publisherId}), which is not in the trusted publisher keyring.`,
    };
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      key.publicKeyJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const sigBytes = Uint8Array.from(atob(signature.signatureBase64), (c) =>
      c.charCodeAt(0)
    );
    const payloadBytes = new TextEncoder().encode(packageSha256);
    const verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      cryptoKey,
      sigBytes,
      payloadBytes
    );
    if (verified) {
      return {
        trustStatus: "verified",
        note: `Cryptographically verified signature from trusted publisher "${signature.publisherId}".`,
      };
    }
    return {
      trustStatus: "unverified-signature",
      note: "Signature verification failed: signature does not match package digest.",
    };
  } catch {
    return {
      trustStatus: "unverified-signature",
      note: "Signature could not be cryptographically verified.",
    };
  }
}
