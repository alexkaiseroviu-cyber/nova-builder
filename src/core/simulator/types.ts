/**
 * Typed contracts for NOVA BUILDER's OmniEmu iOS Simulator integration
 * over the omniemu-iossim-v1 postMessage protocol.
 */

export const IOSSIM_API_PROTOCOL = "omniemu-iossim-v1" as const;

export type IosDevicePresetId =
  | "iphone-se-3"
  | "iphone-13-mini"
  | "iphone-14"
  | "iphone-15"
  | "iphone-15-pro"
  | "iphone-15-pro-max"
  | "iphone-16-pro";

export interface IosDevicePresetInfo {
  presetId: IosDevicePresetId;
  modelName: string;
  logicalWidthPt: number;
  logicalHeightPt: number;
  scaleFactor: 2 | 3;
  cutoutKind: "none" | "notch" | "dynamic-island";
}

export const IOS_DEVICE_PRESETS: readonly IosDevicePresetInfo[] = [
  {
    presetId: "iphone-15-pro",
    modelName: "iPhone 15 Pro",
    logicalWidthPt: 393,
    logicalHeightPt: 852,
    scaleFactor: 3,
    cutoutKind: "dynamic-island",
  },
  {
    presetId: "iphone-15",
    modelName: "iPhone 15",
    logicalWidthPt: 393,
    logicalHeightPt: 852,
    scaleFactor: 3,
    cutoutKind: "dynamic-island",
  },
  {
    presetId: "iphone-15-pro-max",
    modelName: "iPhone 15 Pro Max",
    logicalWidthPt: 430,
    logicalHeightPt: 932,
    scaleFactor: 3,
    cutoutKind: "dynamic-island",
  },
  {
    presetId: "iphone-16-pro",
    modelName: "iPhone 16 Pro",
    logicalWidthPt: 402,
    logicalHeightPt: 874,
    scaleFactor: 3,
    cutoutKind: "dynamic-island",
  },
  {
    presetId: "iphone-14",
    modelName: "iPhone 14",
    logicalWidthPt: 390,
    logicalHeightPt: 844,
    scaleFactor: 3,
    cutoutKind: "notch",
  },
  {
    presetId: "iphone-13-mini",
    modelName: "iPhone 13 mini",
    logicalWidthPt: 375,
    logicalHeightPt: 812,
    scaleFactor: 3,
    cutoutKind: "notch",
  },
  {
    presetId: "iphone-se-3",
    modelName: "iPhone SE (3rd gen)",
    logicalWidthPt: 375,
    logicalHeightPt: 667,
    scaleFactor: 2,
    cutoutKind: "none",
  },
] as const;

export type IosOrientation = "portrait" | "landscape-left" | "landscape-right";

export type IosLifecycleAction = "boot" | "lock" | "unlock" | "restart" | "shutdown";

export type IosLifecycleState =
  | "off"
  | "booting"
  | "locked"
  | "unlocked"
  | "restarting"
  | "shutting-down";

export interface IosDeviceProfileSummary {
  presetId: string;
  modelName: string;
  logicalWidthPt: number;
  logicalHeightPt: number;
  scaleFactor: number;
}

export interface IosDeviceSummary {
  id: string;
  name: string;
  profile: IosDeviceProfileSummary;
  lifecycleState: IosLifecycleState;
  orientation: IosOrientation;
  os?: {
    activeAppId?: string | null;
  };
}

export interface IosMountedAppRecord {
  manifest: {
    bundleId: string;
    displayName: string;
    version: string;
    entry: { kind: "preview-url"; url: string } | { kind: string };
  };
  lifecycleState?: string;
}

export interface IosScreenshotRecord {
  id: string;
  capturedAt: number;
  dataUrl: string;
  label?: string;
  widthPx?: number;
  heightPx?: number;
}

export interface IosConsoleLogEntry {
  id: string;
  timestamp: number;
  deviceId: string;
  category: string;
  level: string;
  message: string;
  source?: string;
}

export type IosSimulatorApiCommand =
  | { command: "device.list" }
  | { command: "handshake" }
  | { command: "device.getState"; deviceId: string }
  | { command: "device.lifecycle"; deviceId: string; action: IosLifecycleAction; immediate?: boolean }
  | { command: "device.setOrientation"; deviceId: string; orientation: IosOrientation }
  | { command: "device.reset"; deviceId: string; clearApps?: boolean }
  | {
      command: "app.mountPreviewUrl";
      deviceId: string;
      url: string;
      displayName?: string;
      allowedOrigins?: string[];
    }
  | { command: "display.screenshot"; deviceId: string; label?: string }
  | { command: "display.listScreenshots"; deviceId: string }
  | { command: "console.getLogs"; deviceId?: string; limit?: number }
  | { command: "os.goHome"; deviceId: string };

export type IosSimulatorRequestEnvelope = IosSimulatorApiCommand & {
  protocol: typeof IOSSIM_API_PROTOCOL;
  id: string;
};

export interface IosSimulatorHandshake {
  protocol: typeof IOSSIM_API_PROTOCOL;
  protocolVersion: 1;
  activeDeviceId: string | null;
  deviceIds: string[];
}

export interface IosSimulatorApiResponse<T = unknown> {
  protocol: string;
  protocolVersion?: number;
  activeDeviceId?: string | null;
  id?: string;
  ok: boolean;
  simulationMode?: string;
  status?: "ok" | "error" | "unsupported";
  data?: T;
  error?: string;
}

export type IosSimulatorErrorCode =
  | "invalid_simulator_url"
  | "unreachable"
  | "protocol_mismatch"
  | "origin_mismatch"
  | "url_not_allowlisted"
  | "command_failed"
  | "unsupported"
  | "no_device"
  | "disposed";

export class IosSimulatorError extends Error {
  readonly code: IosSimulatorErrorCode;
  readonly details?: string;

  constructor(code: IosSimulatorErrorCode, message: string, details?: string) {
    super(message);
    this.name = "IosSimulatorError";
    this.code = code;
    this.details = details;
  }
}

export type IosSimulatorConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "unreachable"
  | "protocol_mismatch"
  | "error";
