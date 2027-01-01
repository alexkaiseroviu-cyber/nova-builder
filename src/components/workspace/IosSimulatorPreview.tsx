import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  RotateCw,
  Send,
  Smartphone,
  Unplug,
  X,
} from "lucide-react";
import {
  buildOmniEmuEmbedUrl,
  DEFAULT_OMNIEMU_URL,
  IOS_DEVICE_PRESETS,
  IosSimulatorClient,
  IosSimulatorError,
  persistOmniEmuUrl,
  resolveInitialOmniEmuUrl,
  validateSimulatorPreviewUrl,
  validateSimulatorUrl,
  type IosDevicePresetId,
  type IosDeviceSummary,
  type IosOrientation,
  type IosScreenshotRecord,
  type IosSimulatorConnectionState,
} from "../../core/simulator";

export interface IosSimulatorPreviewProps {
  /** NOVA's currently running preview URL (e.g. http://127.0.0.1:8787/...). */
  previewUrl?: string | null;
  /** Whether NOVA's local preview runtime is currently running. */
  runtimeRunning: boolean;
  /** Whether the local gateway is reachable. */
  gatewayReachable: boolean;
  /** Optional project name used as the mounted app display name in OmniEmu. */
  projectName?: string;
  /** Optional callback to start NOVA's local preview runtime. */
  onStartRuntime?: () => void;
  /** Optional initial OmniEmu URL override (primarily for tests). */
  initialSimulatorUrl?: string;
  /** Optional request timeout override in ms (primarily for tests). */
  requestTimeoutMs?: number;
}

export function IosSimulatorPreview({
  previewUrl,
  runtimeRunning,
  gatewayReachable,
  projectName = "NOVA Preview",
  onStartRuntime,
  initialSimulatorUrl,
  requestTimeoutMs = 4000,
}: IosSimulatorPreviewProps) {
  const envUrl =
    typeof import.meta !== "undefined"
      ? (import.meta.env?.VITE_OMNIEMU_URL as string | undefined)
      : undefined;

  const [urlInput, setUrlInput] = useState<string>(() => {
    if (initialSimulatorUrl) return initialSimulatorUrl;
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    return resolveInitialOmniEmuUrl(storage, envUrl);
  });
  const [appliedUrl, setAppliedUrl] = useState<string>(() => {
    if (initialSimulatorUrl) return initialSimulatorUrl;
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    return resolveInitialOmniEmuUrl(storage, envUrl);
  });

  const [customPreviewUrl, setCustomPreviewUrl] = useState<string>("");
  const [selectedPreset, setSelectedPreset] = useState<IosDevicePresetId>("iphone-15-pro");
  const [devices, setDevices] = useState<IosDeviceSummary[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [orientation, setOrientation] = useState<IosOrientation>("portrait");
  const [connectionState, setConnectionState] = useState<IosSimulatorConnectionState>("idle");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<{
    title: string;
    message: string;
    details?: string;
  } | null>(null);
  const [mountedUrl, setMountedUrl] = useState<string | null>(null);
  const [screenshots, setScreenshots] = useState<IosScreenshotRecord[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const clientRef = useRef<IosSimulatorClient | null>(null);

  const simUrlValidation = useMemo(() => validateSimulatorUrl(appliedUrl), [appliedUrl]);

  const effectivePreviewUrl = useMemo(() => {
    const manual = customPreviewUrl.trim();
    if (manual) return manual;
    return previewUrl?.trim() ?? "";
  }, [customPreviewUrl, previewUrl]);

  const previewAllowlist = useMemo(() => {
    if (!effectivePreviewUrl) return null;
    return validateSimulatorPreviewUrl(effectivePreviewUrl);
  }, [effectivePreviewUrl]);

  const iframeSrc = useMemo(() => {
    if (!simUrlValidation.valid || !simUrlValidation.normalizedUrl) return null;
    return buildOmniEmuEmbedUrl(simUrlValidation.normalizedUrl, {
      presetId: selectedPreset,
      nonce: reloadNonce,
    });
  }, [simUrlValidation, selectedPreset, reloadNonce]);

  const activeDevice = useMemo(() => {
    if (devices.length === 0) return null;
    return devices.find((d) => d.id === selectedDeviceId) ?? devices[0] ?? null;
  }, [devices, selectedDeviceId]);

  // Create / recreate typed postMessage client whenever the target origin changes
  useEffect(() => {
    clientRef.current?.dispose();
    clientRef.current = null;

    if (!simUrlValidation.valid || !simUrlValidation.origin) {
      setConnectionState("error");
      setErrorBanner({
        title: "Invalid OmniEmu URL",
        message: simUrlValidation.error ?? "Enter a valid http:// or https:// OmniEmu URL.",
      });
      return;
    }

    const client = new IosSimulatorClient({
      getTargetWindow: () => iframeRef.current?.contentWindow ?? null,
      targetOrigin: simUrlValidation.origin,
      requestTimeoutMs,
    });
    clientRef.current = client;
    setConnectionState("connecting");
    setErrorBanner(null);

    return () => {
      client.dispose();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
    };
  }, [simUrlValidation, requestTimeoutMs]);

  const handleSimulatorError = useCallback((err: unknown, fallbackTitle: string) => {
    if (err instanceof IosSimulatorError) {
      if (err.code === "unreachable") {
        setConnectionState("unreachable");
        setErrorBanner({
          title: "OmniEmu Unreachable",
          message: err.message,
          details: err.details,
        });
        return;
      }
      if (err.code === "protocol_mismatch") {
        setConnectionState("protocol_mismatch");
        setErrorBanner({
          title: "Protocol Version Mismatch",
          message: err.message,
          details: err.details,
        });
        return;
      }
      if (err.code === "url_not_allowlisted") {
        setErrorBanner({
          title: "Preview URL Outside Allowlist",
          message: err.message,
          details:
            "OmniEmu only mounts preview URLs from localhost, 127.0.0.1, https://*.vercel.app, or explicit allowedOrigins.",
        });
        return;
      }
      setErrorBanner({
        title: fallbackTitle,
        message: err.message,
        details: err.details,
      });
      return;
    }

    setErrorBanner({
      title: fallbackTitle,
      message: err instanceof Error ? err.message : "Unexpected simulator error.",
    });
  }, []);

  const mountUrlOnDevice = useCallback(
    async (deviceId: string, urlToMount: string) => {
      const client = clientRef.current;
      if (!client || client.isDisposed()) return;

      const check = validateSimulatorPreviewUrl(urlToMount);
      if (!check.allowed || !check.normalizedUrl) {
        setErrorBanner({
          title: "Preview URL Outside Allowlist",
          message: check.error ?? "Preview URL is not allowed by OmniEmu.",
          details:
            "Allowed origins: localhost, 127.0.0.1, https://*.vercel.app, or explicit allowedOrigins.",
        });
        return;
      }

      setBusyAction("mount");
      setErrorBanner(null);
      try {
        await client.mountPreviewUrl(deviceId, check.normalizedUrl, {
          displayName: projectName,
        });
        setMountedUrl(check.normalizedUrl);
        setStatusMessage(`Mounted ${check.normalizedUrl}`);
      } catch (err) {
        handleSimulatorError(err, "Failed to Mount Preview URL");
      } finally {
        setBusyAction(null);
      }
    },
    [handleSimulatorError, projectName]
  );

  const connectToSimulator = useCallback(async () => {
    const client = clientRef.current;
    if (!client || client.isDisposed()) return;

    setConnectionState("connecting");
    setErrorBanner(null);
    setBusyAction("connect");

    try {
      const list = await client.connect();
      setDevices(list);
      setConnectionState("connected");

      const matching =
        list.find(
          (d) => d.id === client.getActiveDeviceId() && d.profile?.presetId === selectedPreset
        ) ??
        list.find((d) => d.profile?.presetId === selectedPreset) ??
        list.find((d) => d.id === client.getActiveDeviceId()) ??
        list[0] ??
        null;

      if (!matching) {
        setSelectedDeviceId(null);
        setStatusMessage("Connected to OmniEmu, but no virtual iOS devices were returned.");
        return;
      }

      setSelectedDeviceId(matching.id);
      setOrientation(matching.orientation ?? "portrait");

      // Ensure device is unlocked so mounted previews are immediately visible
      if (matching.lifecycleState === "off" || matching.lifecycleState === "locked") {
        await client.lifecycle(matching.id, "unlock", true).catch(() => {});
      }

      setStatusMessage(`Connected · ${matching.name} (${matching.profile.modelName})`);

      if (effectivePreviewUrl && validateSimulatorPreviewUrl(effectivePreviewUrl).allowed) {
        await mountUrlOnDevice(matching.id, effectivePreviewUrl);
      }
    } catch (err) {
      handleSimulatorError(err, "Simulator Connection Failed");
    } finally {
      setBusyAction(null);
    }
  }, [effectivePreviewUrl, handleSimulatorError, mountUrlOnDevice, selectedPreset]);

  // Auto-mount when NOVA's preview URL changes while connected
  useEffect(() => {
    if (
      connectionState === "connected" &&
      activeDevice &&
      effectivePreviewUrl &&
      effectivePreviewUrl !== mountedUrl &&
      validateSimulatorPreviewUrl(effectivePreviewUrl).allowed
    ) {
      void mountUrlOnDevice(activeDevice.id, effectivePreviewUrl);
    }
  }, [activeDevice, connectionState, effectivePreviewUrl, mountedUrl, mountUrlOnDevice]);

  const handleApplySimulatorUrl = () => {
    const check = validateSimulatorUrl(urlInput);
    if (!check.valid || !check.normalizedUrl) {
      setErrorBanner({
        title: "Invalid OmniEmu URL",
        message: check.error ?? "Enter a valid http:// or https:// URL.",
      });
      return;
    }
    if (typeof window !== "undefined") {
      persistOmniEmuUrl(check.normalizedUrl, window.localStorage);
    }
    setAppliedUrl(check.normalizedUrl);
    setMountedUrl(null);
    setDevices([]);
    setSelectedDeviceId(null);
    setReloadNonce((n) => n + 1);
  };

  const handleRotate = async () => {
    const client = clientRef.current;
    if (!client || !activeDevice) return;

    const next: IosOrientation =
      orientation === "portrait" ? "landscape-left" : "portrait";
    setBusyAction("rotate");
    setErrorBanner(null);
    try {
      const updated = await client.setOrientation(activeDevice.id, next);
      setOrientation(updated?.orientation ?? next);
      setStatusMessage(`Orientation: ${next}`);
    } catch (err) {
      handleSimulatorError(err, "Rotate Failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleScreenshot = async () => {
    const client = clientRef.current;
    if (!client || !activeDevice) return;

    setBusyAction("screenshot");
    setErrorBanner(null);
    try {
      const shot = await client.captureScreenshot(
        activeDevice.id,
        `${projectName} (${orientation})`
      );
      if (shot && typeof shot.dataUrl === "string") {
        setScreenshots((prev) => [shot, ...prev].slice(0, 8));
        setStatusMessage("Captured simulator screenshot.");
      }
    } catch (err) {
      handleSimulatorError(err, "Screenshot Failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleMountClick = () => {
    if (!effectivePreviewUrl) {
      setErrorBanner({
        title: "No Preview URL Available",
        message:
          "Start NOVA's Live Preview or enter an allowlisted preview URL (localhost, 127.0.0.1, or https://*.vercel.app).",
      });
      return;
    }
    if (!activeDevice) {
      const check = validateSimulatorPreviewUrl(effectivePreviewUrl);
      if (!check.allowed) {
        setErrorBanner({
          title: "Preview URL Outside Allowlist",
          message: check.error ?? "Preview URL is outside OmniEmu's allowlist.",
          details:
            "Allowed origins: localhost, 127.0.0.1, https://*.vercel.app, or explicit allowedOrigins.",
        });
        return;
      }
      setErrorBanner({
        title: "Simulator Not Connected",
        message: "Connect to OmniEmu over omniemu-iossim-v1 before mounting a preview URL.",
      });
      return;
    }
    void mountUrlOnDevice(activeDevice.id, effectivePreviewUrl);
  };

  const handlePresetChange = (nextPreset: IosDevicePresetId) => {
    setSelectedPreset(nextPreset);
    const matched = devices.find((d) => d.profile?.presetId === nextPreset);
    if (matched) {
      setSelectedDeviceId(matched.id);
      setOrientation(matched.orientation ?? "portrait");
      setStatusMessage(`Selected ${matched.name} (${matched.profile.modelName})`);
    }
  };

  const connectionBadge = (() => {
    switch (connectionState) {
      case "connected":
        return (
          <span
            data-testid="iossim-connection-status"
            className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
          >
            <CheckCircle2 className="h-3 w-3" />
            Connected
          </span>
        );
      case "connecting":
        return (
          <span
            data-testid="iossim-connection-status"
            className="inline-flex items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300"
          >
            <Loader2 className="h-3 w-3 animate-spin" />
            Connecting
          </span>
        );
      case "unreachable":
        return (
          <span
            data-testid="iossim-connection-status"
            className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
          >
            <Unplug className="h-3 w-3" />
            Unreachable
          </span>
        );
      case "protocol_mismatch":
        return (
          <span
            data-testid="iossim-connection-status"
            className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300"
          >
            <AlertTriangle className="h-3 w-3" />
            Protocol Mismatch
          </span>
        );
      case "error":
        return (
          <span
            data-testid="iossim-connection-status"
            className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300"
          >
            <AlertTriangle className="h-3 w-3" />
            Error
          </span>
        );
      default:
        return (
          <span
            data-testid="iossim-connection-status"
            className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300"
          >
            Idle
          </span>
        );
    }
  })();

  return (
    <div
      data-testid="ios-simulator-preview"
      className="flex h-full min-h-0 w-full flex-1 flex-col overflow-y-auto bg-slate-950"
    >
      {/* Simulator configuration & controls bar */}
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
              <Smartphone className="h-3 w-3" />
              iOS Simulation (Web Preview)
            </span>
            {connectionBadge}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="iOS Device Profile"
              value={selectedPreset}
              onChange={(e) => handlePresetChange(e.target.value as IosDevicePresetId)}
              className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-100"
            >
              {IOS_DEVICE_PRESETS.map((preset) => (
                <option key={preset.presetId} value={preset.presetId}>
                  {preset.modelName} ({preset.logicalWidthPt}×{preset.logicalHeightPt}pt)
                </option>
              ))}
            </select>

            {devices.length > 1 && (
              <select
                aria-label="Simulator Device Instance"
                value={activeDevice?.id ?? ""}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-100"
              >
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.profile.modelName})
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => void handleRotate()}
              disabled={connectionState !== "connected" || !activeDevice || busyAction !== null}
              title="Toggle portrait / landscape orientation"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCw className="h-3 w-3" />
              Rotate
            </button>

            <button
              type="button"
              onClick={() => void handleScreenshot()}
              disabled={connectionState !== "connected" || !activeDevice || busyAction !== null}
              title="Capture simulator screenshot"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Camera className="h-3 w-3" />
              Screenshot
            </button>
          </div>
        </div>

        {/* OmniEmu host URL input */}
        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor="omniemu-url-input" className="text-slate-400">
            OmniEmu URL:
          </label>
          <input
            id="omniemu-url-input"
            aria-label="OmniEmu URL"
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleApplySimulatorUrl();
            }}
            placeholder={DEFAULT_OMNIEMU_URL}
            className="min-w-[140px] flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500"
          />
          <button
            type="button"
            onClick={handleApplySimulatorUrl}
            className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-indigo-500"
          >
            <RefreshCw className="h-3 w-3" />
            Load
          </button>
          <button
            type="button"
            onClick={() => void connectToSimulator()}
            disabled={!simUrlValidation.valid || busyAction !== null}
            title="Retry omniemu-iossim-v1 postMessage handshake"
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            Reconnect
          </button>
          {simUrlValidation.valid && simUrlValidation.normalizedUrl && (
            <a
              href={iframeSrc ?? simUrlValidation.normalizedUrl}
              aria-label="Open OmniEmu in a new tab"
              target="_blank"
              rel="noopener noreferrer"
              title="Open OmniEmu in a new tab"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700 hover:text-white"
            >
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>

        {/* Preview URL mount row */}
        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor="iossim-preview-url-input" className="text-slate-400">
            App URL:
          </label>
          <input
            id="iossim-preview-url-input"
            aria-label="Preview URL to mount"
            type="url"
            value={customPreviewUrl}
            onChange={(e) => setCustomPreviewUrl(e.target.value)}
            placeholder={
              previewUrl
                ? `Active NOVA preview: ${previewUrl}`
                : "Start Live Preview or enter http://127.0.0.1:... / https://*.vercel.app"
            }
            className="min-w-[140px] flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500"
          />
          <button
            type="button"
            onClick={handleMountClick}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Send className="h-3 w-3" />
            Mount Preview
          </button>
          {!runtimeRunning && gatewayReachable && onStartRuntime && (
            <button
              type="button"
              onClick={onStartRuntime}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-200 hover:bg-emerald-500/25"
            >
              <Play className="h-3 w-3" />
              Start NOVA Preview
            </button>
          )}
        </div>

        {/* Status line */}
        {(statusMessage || mountedUrl) && (
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-slate-400">
            <span className="truncate">{statusMessage ?? `Mounted: ${mountedUrl}`}</span>
            <span className="shrink-0 font-mono text-slate-500">
              protocol: omniemu-iossim-v1 · {orientation}
            </span>
          </div>
        )}
      </div>

      {/* Inline allowlist warning when user enters a disallowed preview URL */}
      {previewAllowlist && !previewAllowlist.allowed && !errorBanner && (
        <div
          role="alert"
          data-testid="iossim-allowlist-warning"
          className="flex items-start gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">Preview URL outside OmniEmu allowlist</p>
            <p className="mt-0.5 text-[11px] text-amber-200/80">{previewAllowlist.error}</p>
          </div>
        </div>
      )}

      {/* Error banner */}
      {errorBanner && (
        <div
          role="alert"
          data-testid="iossim-error-banner"
          className="flex shrink-0 items-start gap-2 break-words border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{errorBanner.title}</p>
            <p className="mt-0.5 text-[11px] text-rose-200/90">{errorBanner.message}</p>
            {errorBanner.details && (
              <p className="mt-0.5 text-[11px] text-rose-200">{errorBanner.details}</p>
            )}
          </div>
          <button
            type="button"
            aria-label="Dismiss simulator error"
            onClick={() => setErrorBanner(null)}
            className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Captured screenshots strip */}
      {screenshots.length > 0 && (
        <div
          data-testid="iossim-screenshots-strip"
          className="flex shrink-0 flex-wrap items-center gap-2 overflow-x-auto border-b border-slate-800 bg-slate-900/80 px-3 py-2"
        >
          <span className="shrink-0 text-[10px] font-medium text-slate-400">
            Captures ({screenshots.length}):
          </span>
          {screenshots.map((shot) => (
            <div
              key={shot.id}
              className="flex shrink-0 items-center gap-1.5 rounded border border-slate-700 bg-slate-950 p-1"
            >
              <img
                src={shot.dataUrl}
                alt={shot.label ?? "iOS Simulator screenshot"}
                className="h-10 w-auto rounded object-contain"
              />
              <a
                href={shot.dataUrl}
                download={`nova-iossim-${shot.id}.png`}
                title="Download PNG screenshot"
                className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-1 text-[10px] text-slate-200 hover:bg-slate-700"
              >
                <Download className="h-3 w-3" />
                PNG
              </a>
            </div>
          ))}
          {mountedUrl && (
            <p className="w-full text-[10px] text-amber-200">
              OmniEmu screenshots capture the simulator canvas only; app content may be missing.
            </p>
          )}
        </div>
      )}

      {/* Embedded OmniEmu iOS Simulator iframe */}
      <div className="relative flex min-h-[580px] flex-1 flex-col bg-slate-950">
        {iframeSrc ? (
          <iframe
            ref={iframeRef}
            key={iframeSrc}
            data-testid="omniemu-simulator-iframe"
            title="OmniEmu iOS Simulator Device Preview"
            src={iframeSrc}
            onLoad={() => void connectToSimulator()}
            sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
            className="h-full w-full flex-1 border-0 bg-slate-950"
          />
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-slate-400">
            Enter a valid OmniEmu URL above to load the iOS Simulator preview.
          </div>
        )}
      </div>

    </div>
  );
}
