# NOVA BUILDER — iOS Simulator Integration Design

**Date:** January 1, 2027  
**Engine Repository:** `alexkaiseroviu-cyber/omniemu` (`src/lib/iossim/`)  
**Consumer Repository:** `alexkaiseroviu-cyber/nova-builder`  
**Status:** Consumer Integration Implemented (`src/core/simulator/`, `src/components/workspace/IosSimulatorPreview.tsx`)

---

## 1. Architectural Decision

NOVA BUILDER does **not** implement or duplicate an iOS simulator engine. Instead, NOVA BUILDER consumes the **iOS Simulation** engine built in `alexkaiseroviu-cyber/omniemu` as a device preview target for NOVA projects, controlled exclusively through OmniEmu's **External Integration API** (`omniemu-iossim-v1`).

### Honest Platform Boundary
- **In-Browser Device Preview (`iOS Simulation (Web Preview)`):** Displays NOVA's generated web applications (served by NOVA's Local Runtime Preview at `127.0.0.1:8787` or Vercel preview URLs) inside OmniEmu's virtual iPhone viewport with accurate point resolutions, scale factors, Dynamic Island / notch cutouts, safe area insets, orientation, status indicators, and touch/gesture simulation.
- **Not Native iOS Execution:** Web projects previewed in the simulator are explicitly labeled **`iOS Simulation (Web Preview)`**. NOVA BUILDER never represents web builds as native Mach-O iOS binaries.
- **Optional macOS `simctl` Bridge:** Genuine native iOS/Swift execution remains in OmniEmu's macOS `tools/simctl-bridge/` CLI (macOS only; unsupported in the browser).

---

## 2. How It Fits NOVA BUILDER's Existing Architecture

The iOS Simulator preview plugs into NOVA's **Live Preview Panel** (`src/components/workspace/LivePreviewPanel.tsx`) as a **Device Preview (iOS Simulator)** mode toggle alongside the standard Web Preview:

```
NOVA BUILDER Workspace (LivePreviewPanel)
  ├── Web Preview (existing desktop/tablet/mobile/full iframe)
  └── Device Preview (iOS Simulator) (IosSimulatorPreview.tsx)
        ├── Configurable OmniEmu URL (default https://omniemu.vercel.app, VITE_OMNIEMU_URL, or preview deployment URL)
        ├── Typed postMessage client (src/core/simulator/iosSimulatorClient.ts)
        ├── Strict origin & omniemu-iossim-v1 protocol checks
        └── Mounts NOVA's active preview URL via app.mountPreviewUrl (allowlist validated)
```

---

## 3. External Integration API Contract (`omniemu-iossim-v1`)

### Transport & Security
- **Embed URL:** `<origin>/?machine=iossim&preset=<profileId>`. OmniEmu focuses an existing device with that profile or creates one.
- **Transport:** `window.postMessage` flat envelope (`{ protocol: "omniemu-iossim-v1", id, command, ... }`).
- **Origin Isolation:** NOVA's `IosSimulatorClient` only accepts responses whose `event.origin` exactly matches the configured OmniEmu origin.
- **Protocol Version Validation:** Responses use `protocol: "omniemu-iossim-v1"` and `protocolVersion: 1`. A different protocol or protocol version is rejected with `protocol_mismatch`.
- **Handshake & Active Device:** `device.list` is the handshake. Its response contains the device array in `data` and a top-level `activeDeviceId`, which NOVA uses to prefer the device OmniEmu focused. OmniEmu queues messages received before React mounts. An optional `handshake` command returns `{ protocol, protocolVersion: 1, activeDeviceId, deviceIds }`.
- **Embedding Origins:** OmniEmu accepts parent pages on localhost, 127.0.0.1 and `[::1]` (any port), `https://*.vercel.app`, and origins configured in OmniEmu's `VITE_IOSSIM_EMBED_ORIGINS`. Its CSP `frame-ancestors` permits localhost, 127.0.0.1 and `*.vercel.app` by default.
- **Message Limits:** Request `id` values are strings of 1–128 characters. Messages must be JSON-compatible and no larger than 512 KiB.
- **Screenshot Limitation:** `display.screenshot` captures OmniEmu's display canvas. App previews rendered in HTML iframes above that canvas may not appear in the downloaded PNG, even though they are visible in the live simulator.
- **Preview URL Allowlist:** Mirrors OmniEmu's `isAllowedPreviewUrl` (`localhost`, `127.0.0.1`, `[::1]`, `https://*.vercel.app`, `https://*.omniemu.app`, or explicit `allowedOrigins`).

### Commands Used by NOVA BUILDER

| Command | Payload | Effect |
| --- | --- | --- |
| `device.list` | `{}` | Handshake & enumerates virtual iOS devices. |
| `device.lifecycle` | `{ deviceId, action: "unlock", immediate: true }` | Ensures device is unlocked before mounting preview. |
| `device.setOrientation` | `{ deviceId, orientation: "portrait" \| "landscape-left" \| "landscape-right" }` | Rotates virtual device display & safe areas. |
| `app.mountPreviewUrl` | `{ deviceId, url, displayName?, allowedOrigins? }` | Mounts NOVA's allowlisted preview URL inside the simulated iPhone. |
| `display.screenshot` | `{ deviceId, label? }` | Captures a PNG data URL screenshot from OmniEmu. |
| `console.getLogs` | `{ deviceId?, limit? }` | Reads structured simulator console logs. |

---

## 4. OmniEmu Host Requirement

Device Preview requires **OmniEmu v1.0.0** ([OmniEmu PR #9](https://github.com/alexkaiseroviu-cyber/omniemu/pull/9)) or later, which includes the embedded `omniemu-iossim-v1` `postMessage` bridge. The full contract is in OmniEmu's `docs/ios-sim/API-PROTOCOL-v1.md`.

It will **not** work with the default host, **https://omniemu.vercel.app**, until the OmniEmu iOS Simulator PR stack through PR #9 is merged and deployed. Until then, load a local build or preview deployment of OmniEmu v1.0.0, or set `VITE_OMNIEMU_URL` to that deployment. If the configured host does not respond, NOVA reports **Unreachable** and explains this requirement.
