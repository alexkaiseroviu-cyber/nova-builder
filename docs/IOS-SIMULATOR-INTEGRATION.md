# NOVA BUILDER — iOS Simulator Integration Design

**Date:** January 1, 2027  
**Engine Repository:** `alexkaiseroviu-cyber/omniemu` (`src/lib/iossim/`)  
**Consumer Repository:** `alexkaiseroviu-cyber/nova-builder`  
**Status:** Phase 1 Architecture & Contract Specification (Implementation begins after OmniEmu Phase 2/5 milestones)

---

## 1. Architectural Decision

NOVA BUILDER will **not** implement or duplicate an iOS simulator engine. Instead, NOVA BUILDER consumes the **iOS Simulation** engine built in `alexkaiseroviu-cyber/omniemu` as a device preview target for NOVA projects, controlled exclusively through OmniEmu's **External Integration API** (`src/lib/iossim/external-api.ts`).

### Honest Platform Boundary
- **In-Browser Device Preview (`iOS Simulation`):** Displays NOVA's generated web applications (served by NOVA's Phase 5 Local Runtime Preview at `127.0.0.1:8787`) inside OmniEmu's virtual iPhone viewport with accurate point resolutions, scale factors, Dynamic Island / notch cutouts, safe area insets, orientation, status indicators, and touch/gesture simulation.
- **Not Native iOS Execution:** Web projects previewed in the simulator are explicitly labeled **`iOS Simulation (Web Preview)`**. NOVA BUILDER never represents web builds as native Mach-O iOS binaries.
- **Optional macOS `simctl` Bridge (Phase 5+):** For genuine iOS/Swift projects on macOS hosts (or GitHub Actions `macos-*` runners), NOVA's local gateway (`gateway/server.ts`) may optionally forward supported commands to OmniEmu's planned macOS `simctl` bridge, which invokes Apple's official `xcrun simctl` and `xcodebuild test`. On Linux and Windows, this bridge is reported as **Unsupported**.

---

## 2. How It Fits NOVA BUILDER's Existing Architecture

NOVA BUILDER already enforces a strict process boundary (Phase 5 & Phase 13):
1. **Browser Workspace UI (`src/components/`):** Code editor, Preview panel, Diagnostics Console, and Plugin Studio.
2. **Local Gateway (`gateway/server.ts` on `127.0.0.1:8787`):** Serves live project preview URLs and SSE diagnostics.
3. **Isolated Preview Worker (`gateway/runtime/previewWorker.ts`):** Runs the active NOVA project in a scrubbed child process.

The iOS Simulator preview plugs into the **Preview panel** as an optional **Device Mode** toggle alongside the existing desktop `<iframe>` preview:

```
NOVA BUILDER Workspace (Preview Panel)
  ├── Standard Web Preview (existing Phase 5 iframe)
  └── iOS Simulation Preview (new consumer mode)
        ├── Embeds OmniEmu iOS Simulation viewport (iframe or package export)
        ├── Communicates via typed External Integration API (postMessage JSON-RPC)
        └── Injects active NOVA project preview URL (localhost / 127.0.0.1 only)
```

---

## 3. External Integration API Contract (v1)

NOVA BUILDER sends versioned, schema-validated commands to OmniEmu's `IosSimulatorExternalApi` and receives typed responses:

### Transport & Security
- **Transport:** `window.postMessage` JSON-RPC envelope (`{ protocol: "omniemu-iossim-v1", id, command, payload }`) when embedded, or direct in-memory `IosSimulatorExternalApi.execute()` if imported as a workspace package.
- **Origin Isolation:** Both sides enforce an explicit origin allowlist. Messages from unexpected origins or failing Zod/runtime schema validation are rejected without side effects.
- **No Host Escape:** Commands only mutate the targeted virtual device instance inside OmniEmu's sandboxed state; no host filesystem or shell access is exposed through the browser API.

### Command Surface

| Command | Phase Available | Payload | Effect |
| --- | --- | --- | --- |
| `device.getState` | **Phase 2** | `{ deviceId }` | Returns profile, lifecycle state, orientation, battery, network, clock, and frame timing. |
| `device.lifecycle` | **Phase 2** | `{ deviceId, action: "boot" \| "lock" \| "unlock" \| "restart" \| "shutdown" }` | Transitions device power/lock state. |
| `device.setOrientation` | **Phase 2** | `{ deviceId, orientation: "portrait" \| "landscape-left" \| "landscape-right" }` | Rotates logical display, safe areas, and touch transform. |
| `device.setStatus` | **Phase 2** | `{ deviceId, batteryLevel?, charging?, wifiConnected?, cellularBars?, airplaneMode? }` | Updates simulated status bar indicators. |
| `input.tap` | **Phase 2** | `{ deviceId, x, y }` | Injects a logical-point tap at `(x, y)`. |
| `input.gesture` | **Phase 2** | `{ deviceId, kind: "long-press" \| "swipe" \| "pinch" \| "home", ... }` | Executes a deterministic multi-touch or swipe gesture. |
| `display.screenshot` | **Phase 2** | `{ deviceId }` | Captures a PNG data URL from the Canvas 2D display renderer. |
| `console.getLogs` | **Phase 2** | `{ deviceId, limit? }` | Returns structured device/input/lifecycle logs. |
| `app.mountPreviewUrl` | **Phase 5** | `{ deviceId, url }` | Mounts NOVA's local preview URL inside the simulated app viewport (restricted to `http://127.0.0.1:*` / `http://localhost:*`). |
| `sensors.inject` | **Phase 4** | `{ deviceId, gps?, accelerometer?, biometricResult? }` | Injects deterministic sensor values. |
| `network.setProfile` | **Phase 4** | `{ deviceId, profile: "wifi" \| "5g" \| "3g" \| "offline" }` | Applies simulated network conditions. |
| `test.runScenario` | **Phase 6** | `{ deviceId, steps }` | Runs an automated UI test script and returns pass/fail assertions + screenshots. |

---

## 4. Integration Status Matrix

| Capability | Status | Notes |
| --- | --- | --- |
| Integration architecture & External API v1 contract | **Implemented / Verified** | Documented here and aligned with `omniemu/src/lib/iossim/external-api.ts`. |
| OmniEmu Phase 2 Device Core API endpoints | **Implemented (in OmniEmu)** | Lifecycle, orientation, status, touch/gesture, screenshot, and logs ready in OmniEmu PR. |
| NOVA Preview Panel "iOS Simulation" embed UI | **Unsupported (Planned)** | Will be implemented once OmniEmu Phase 3 (OS UI) and Phase 5 (App Runtime) land. |
| Live NOVA project URL mounting inside virtual device | **Unsupported (Planned — Phase 5)** | Requires OmniEmu Phase 5 sandboxed app viewport. |
| macOS `xcrun simctl` gateway bridge | **Unsupported (Planned — Phase 5, macOS only)** | Requires macOS host or GitHub Actions `macos-*` runner. |

---

## 5. Rollout Plan

1. **Milestone A (Current — Phase 1):** Finalize contract and boundaries across `omniemu` and `nova-builder`.
2. **Milestone B (After OmniEmu Phase 3):** Add an optional "Device Preview (iOS Simulation)" view in NOVA's Preview Panel that connects to OmniEmu's External Integration API for viewport, orientation, safe-area, and screenshot checks.
3. **Milestone C (After OmniEmu Phase 5–6):** Connect NOVA's Phase 10 AI Debugging & Verification workflow to OmniEmu's automation commands so NOVA can capture device screenshots, inject gestures, and inspect mobile layout regressions automatically.
