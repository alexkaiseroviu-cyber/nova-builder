import { checkSdkCompatibility } from "../compatibility";
import {
  NOVA_PLUGIN_SDK_VERSION,
  type InstalledPlugin,
  type PluginPermission,
} from "../contracts";
import {
  isSafePluginFilePath,
  validatePluginManifest,
} from "../manifestValidator";
import type { PluginService } from "../pluginService";
import {
  NOVA_PLUGIN_PACKAGE_FORMAT_VERSION,
  type NovaPluginPackage,
  type NovaPluginSignature,
  type PluginPackageInspection,
} from "./packageContract";
import {
  canonicalJson,
  sha256Hex,
  verifyPackageSignature,
  type TrustedPublisherKey,
} from "./packageCrypto";

const MAX_PACKAGE_BYTES = 1024 * 1024; // 1 MB
const MAX_ENTRY_BYTES = 256 * 1024; // 256 KB
const MAX_ASSET_BYTES = 128 * 1024; // 128 KB
const MAX_ASSET_COUNT = 50;

const FORBIDDEN_EXECUTABLE_EXTENSIONS = [
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".sh",
  ".bash",
  ".zsh",
  ".bat",
  ".cmd",
  ".ps1",
  ".msi",
  ".bin",
  ".elf",
  ".wasm",
  ".com",
  ".app",
  ".deb",
  ".rpm",
  ".dmg",
] as const;

export class PluginPackageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginPackageError";
  }
}

function hasForbiddenExtension(path: string): boolean {
  const lower = path.toLowerCase();
  return FORBIDDEN_EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function validateAssetMap(assets: unknown): Record<string, string> {
  if (!assets || typeof assets !== "object" || Array.isArray(assets)) {
    throw new PluginPackageError("Package assets must be a path-to-content object.");
  }
  const entries = Object.entries(assets as Record<string, unknown>);
  if (entries.length > MAX_ASSET_COUNT) {
    throw new PluginPackageError(
      `Package may contain at most ${MAX_ASSET_COUNT} assets.`
    );
  }
  const clean: Record<string, string> = {};
  for (const [assetPath, content] of entries) {
    if (!isSafePluginFilePath(assetPath)) {
      throw new PluginPackageError(
        `Unsafe asset path rejected: "${assetPath}".`
      );
    }
    if (hasForbiddenExtension(assetPath)) {
      throw new PluginPackageError(
        `Unsupported executable asset format rejected: "${assetPath}".`
      );
    }
    if (typeof content !== "string" || content.length > MAX_ASSET_BYTES) {
      throw new PluginPackageError(
        `Asset "${assetPath}" must be a UTF-8 string no larger than ${MAX_ASSET_BYTES} characters.`
      );
    }
    clean[assetPath] = content;
  }
  return clean;
}

async function computePackageIntegrity(
  manifest: ReturnType<typeof validatePluginManifest>,
  sdkVersion: string,
  entryCode: string | undefined,
  assets: Record<string, string>
) {
  const manifestSha256 = await sha256Hex(canonicalJson(manifest));
  const entrySha256 =
    entryCode !== undefined ? await sha256Hex(entryCode) : undefined;
  const assetSha256: Record<string, string> = {};
  for (const key of Object.keys(assets).sort()) {
    assetSha256[key] = await sha256Hex(assets[key] ?? "");
  }
  const packageSha256 = await sha256Hex(
    canonicalJson({
      formatVersion: NOVA_PLUGIN_PACKAGE_FORMAT_VERSION,
      sdkVersion,
      manifestSha256,
      ...(entrySha256 ? { entrySha256 } : {}),
      assetSha256,
    })
  );
  return {
    algorithm: "sha256" as const,
    manifestSha256,
    ...(entrySha256 ? { entrySha256 } : {}),
    assetSha256,
    packageSha256,
  };
}

export interface CreatePluginPackageInput {
  manifest: unknown;
  entryCode?: string;
  assets?: Record<string, string>;
  sdkVersion?: string;
  signature?: NovaPluginSignature;
}

/**
 * Builds a validated, integrity-hashed .nova-plugin package envelope.
 */
export async function createPluginPackage(
  input: CreatePluginPackageInput
): Promise<NovaPluginPackage> {
  const manifest = validatePluginManifest(input.manifest);
  const sdkVersion = input.sdkVersion ?? manifest.sdkVersion ?? `^${NOVA_PLUGIN_SDK_VERSION}`;

  if (input.entryCode !== undefined) {
    if (typeof input.entryCode !== "string" || input.entryCode.length > MAX_ENTRY_BYTES) {
      throw new PluginPackageError(
        `Plugin entryCode must be a string no larger than ${MAX_ENTRY_BYTES} characters.`
      );
    }
  }

  const assets = validateAssetMap(input.assets ?? {});
  const integrity = await computePackageIntegrity(
    manifest,
    sdkVersion,
    input.entryCode,
    assets
  );

  const pkg: NovaPluginPackage = {
    formatVersion: NOVA_PLUGIN_PACKAGE_FORMAT_VERSION,
    manifest,
    sdkVersion,
    ...(input.entryCode !== undefined ? { entryCode: input.entryCode } : {}),
    assets,
    integrity,
    ...(input.signature ? { signature: input.signature } : {}),
    createdAt: new Date().toISOString(),
  };

  if (JSON.stringify(pkg).length > MAX_PACKAGE_BYTES) {
    throw new PluginPackageError(
      `Package exceeds maximum size of ${MAX_PACKAGE_BYTES} bytes.`
    );
  }
  return pkg;
}

export interface ValidatePackageOptions {
  hostSdkVersion?: string;
  trustedKeys?: readonly TrustedPublisherKey[];
}

export async function validatePluginPackage(
  raw: unknown,
  options: ValidatePackageOptions = {}
): Promise<{
  pkg: NovaPluginPackage;
  trustStatus: "unsigned" | "unverified-signature" | "verified";
  trustNote: string;
}> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PluginPackageError("Plugin package must be a JSON object.");
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new PluginPackageError("Plugin package is not serializable.");
  }
  if (serialized.length > MAX_PACKAGE_BYTES) {
    throw new PluginPackageError(
      `Plugin package exceeds maximum size of ${MAX_PACKAGE_BYTES} bytes.`
    );
  }

  const obj = raw as Record<string, unknown>;
  if (obj.formatVersion !== NOVA_PLUGIN_PACKAGE_FORMAT_VERSION) {
    throw new PluginPackageError(
      `Unsupported package formatVersion: ${String(obj.formatVersion)}.`
    );
  }

  const manifest = validatePluginManifest(obj.manifest);
  const sdkVersion =
    typeof obj.sdkVersion === "string" && obj.sdkVersion.trim()
      ? obj.sdkVersion.trim()
      : manifest.sdkVersion ?? `^${NOVA_PLUGIN_SDK_VERSION}`;

  const compat = checkSdkCompatibility(
    sdkVersion,
    options.hostSdkVersion ?? NOVA_PLUGIN_SDK_VERSION
  );
  if (!compat.compatible) {
    throw new PluginPackageError(
      compat.reason ?? `Plugin package SDK "${sdkVersion}" is incompatible.`
    );
  }

  let entryCode: string | undefined;
  if (obj.entryCode !== undefined) {
    if (typeof obj.entryCode !== "string" || obj.entryCode.length > MAX_ENTRY_BYTES) {
      throw new PluginPackageError("Package entryCode is invalid or exceeds size limit.");
    }
    entryCode = obj.entryCode;
  }

  const assets = validateAssetMap(obj.assets ?? {});

  // Verify cryptographic SHA-256 integrity
  if (!obj.integrity || typeof obj.integrity !== "object" || Array.isArray(obj.integrity)) {
    throw new PluginPackageError("Package integrity metadata is missing.");
  }
  const declared = obj.integrity as Record<string, unknown>;
  if (declared.algorithm !== "sha256") {
    throw new PluginPackageError("Package integrity algorithm must be sha256.");
  }
  const expected = await computePackageIntegrity(
    manifest,
    sdkVersion,
    entryCode,
    assets
  );
  if (
    declared.manifestSha256 !== expected.manifestSha256 ||
    declared.entrySha256 !== expected.entrySha256 ||
    declared.packageSha256 !== expected.packageSha256 ||
    canonicalJson(declared.assetSha256) !== canonicalJson(expected.assetSha256)
  ) {
    throw new PluginPackageError(
      "Package integrity check failed: SHA-256 digest mismatch (package may be corrupted or tampered)."
    );
  }

  const signature = obj.signature as NovaPluginSignature | undefined;
  const sigResult = await verifyPackageSignature(
    expected.packageSha256,
    signature,
    options.trustedKeys
  );

  const pkg: NovaPluginPackage = {
    formatVersion: NOVA_PLUGIN_PACKAGE_FORMAT_VERSION,
    manifest,
    sdkVersion,
    ...(entryCode !== undefined ? { entryCode } : {}),
    assets,
    integrity: expected,
    ...(signature ? { signature } : {}),
    createdAt:
      typeof obj.createdAt === "string" ? obj.createdAt : new Date().toISOString(),
  };

  return {
    pkg,
    trustStatus: sigResult.trustStatus,
    trustNote: sigResult.note,
  };
}

export async function inspectPluginPackage(
  raw: unknown,
  options: ValidatePackageOptions = {}
): Promise<PluginPackageInspection> {
  try {
    const { pkg, trustStatus, trustNote } = await validatePluginPackage(raw, options);
    const compat = checkSdkCompatibility(
      pkg.sdkVersion,
      options.hostSdkVersion ?? NOVA_PLUGIN_SDK_VERSION
    );
    return {
      valid: true,
      pluginId: pkg.manifest.id,
      name: pkg.manifest.name,
      version: pkg.manifest.version,
      sdkVersion: pkg.sdkVersion,
      compatible: compat.compatible,
      ...(compat.reason ? { compatibilityReason: compat.reason } : {}),
      permissions: [...pkg.manifest.permissions],
      assetPaths: Object.keys(pkg.assets).sort(),
      hasEntryCode: Boolean(pkg.entryCode && pkg.entryCode.trim().length > 0),
      packageSha256: pkg.integrity.packageSha256,
      integrityVerified: true,
      trustStatus,
      trustNote,
      errors: [],
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      pluginId: "unknown",
      name: "Invalid Package",
      version: "0.0.0",
      sdkVersion: "unknown",
      compatible: false,
      permissions: [],
      assetPaths: [],
      hasEntryCode: false,
      packageSha256: "",
      integrityVerified: false,
      trustStatus: "unsigned",
      trustNote: "Package failed validation.",
      errors: [msg],
    };
  }
}

export class PluginPackageManager {
  constructor(
    private readonly pluginService: PluginService,
    private readonly options: ValidatePackageOptions = {}
  ) {}

  public async installPackage(
    rawPackage: unknown,
    grantedPermissions: readonly PluginPermission[],
    source: InstalledPlugin["source"] = "package"
  ): Promise<InstalledPlugin> {
    const { pkg, trustStatus } = await validatePluginPackage(
      rawPackage,
      this.options
    );
    return this.pluginService.install(pkg.manifest, grantedPermissions, {
      source,
      packageDigest: pkg.integrity.packageSha256,
      trustStatus,
      ...(pkg.entryCode !== undefined ? { runtimeEntryCode: pkg.entryCode } : {}),
    });
  }

  public async upgradePackage(
    rawPackage: unknown,
    grantedPermissions: readonly PluginPermission[],
    source: InstalledPlugin["source"] = "package"
  ): Promise<InstalledPlugin> {
    const { pkg, trustStatus } = await validatePluginPackage(
      rawPackage,
      this.options
    );
    return this.pluginService.upgrade(pkg.manifest, grantedPermissions, {
      source,
      packageDigest: pkg.integrity.packageSha256,
      trustStatus,
      ...(pkg.entryCode !== undefined ? { runtimeEntryCode: pkg.entryCode } : {}),
    });
  }

  public async rollbackPackage(
    pluginId: string,
    backupId?: string
  ): Promise<InstalledPlugin> {
    return this.pluginService.rollback(pluginId, backupId);
  }

  public async removePackage(pluginId: string): Promise<void> {
    return this.pluginService.uninstall(pluginId);
  }
}
