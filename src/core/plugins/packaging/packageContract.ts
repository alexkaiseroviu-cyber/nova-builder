import type {
  PluginManifest,
  PluginTrustStatus,
} from "../contracts";

export const NOVA_PLUGIN_PACKAGE_FORMAT_VERSION = 1 as const;
export const NOVA_PLUGIN_FILE_EXTENSION = ".nova-plugin" as const;

export interface NovaPluginPackageIntegrity {
  algorithm: "sha256";
  manifestSha256: string;
  entrySha256?: string;
  assetSha256: Record<string, string>;
  packageSha256: string;
}

export interface NovaPluginSignature {
  algorithm: "Ed25519" | "ECDSA-P256";
  keyId: string;
  publisherId: string;
  signatureBase64: string;
  signedAt: string;
}

export interface NovaPluginPackage {
  formatVersion: typeof NOVA_PLUGIN_PACKAGE_FORMAT_VERSION;
  manifest: PluginManifest;
  sdkVersion: string;
  entryCode?: string;
  assets: Record<string, string>;
  integrity: NovaPluginPackageIntegrity;
  signature?: NovaPluginSignature;
  createdAt: string;
}

export interface PluginPackageInspection {
  valid: boolean;
  pluginId: string;
  name: string;
  version: string;
  sdkVersion: string;
  compatible: boolean;
  compatibilityReason?: string;
  permissions: PluginManifest["permissions"];
  assetPaths: string[];
  hasEntryCode: boolean;
  packageSha256: string;
  integrityVerified: boolean;
  trustStatus: PluginTrustStatus;
  trustNote: string;
  errors: string[];
}
