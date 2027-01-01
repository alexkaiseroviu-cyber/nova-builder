import { expect, test } from "@playwright/test";

test.describe("Device Preview (iOS Simulator) browser integration", () => {
  test("embeds simulator frame, handles omniemu-iossim-v1 round-trip, and rejects non-allowlisted URLs", async ({ page }) => {
    // Independent mocked simulator fixture for CI; it does not run or forward commands to OmniEmu.
    await page.route("http://127.0.0.1:19876/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html>
<html>
<head><meta charset="utf-8" /><title>OmniEmu Test Harness</title></head>
<body style="margin:0;background:#0f172a;color:#e2e8f0;font-family:sans-serif;padding:12px;">
  <div id="sim-status">OmniEmu Harness Ready</div>
  <div id="mounted-url"></div>
  <script>
    let orientation = "portrait";
    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object" || !msg.id) return;
      if (msg.command === "device.list") {
        event.source.postMessage({
          protocol: "omniemu-iossim-v1", protocolVersion: 1,
          id: msg.id,
          ok: true,
          status: "ok",
          activeDeviceId: "ios-test-1", data: [{
            id: "ios-test-1",
            name: "iPhone 15 Pro",
            profile: { presetId: "iphone-15-pro", modelName: "iPhone 15 Pro", logicalWidthPt: 393, logicalHeightPt: 852, scaleFactor: 3 },
            lifecycleState: "unlocked",
            orientation
          }]
        }, event.origin);
      } else if (msg.command === "app.mountPreviewUrl") {
        document.getElementById("mounted-url").textContent = "MOUNTED:" + msg.url;
        event.source.postMessage({
          protocol: "omniemu-iossim-v1", protocolVersion: 1,
          id: msg.id,
          ok: true,
          status: "ok",
          data: { manifest: { bundleId: "com.omniemu.preview-local", displayName: msg.displayName || "Preview", version: "1.0.0", entry: { kind: "preview-url", url: msg.url } } }
        }, event.origin);
      } else if (msg.command === "device.setOrientation") {
        orientation = msg.orientation;
        event.source.postMessage({
          protocol: "omniemu-iossim-v1", protocolVersion: 1,
          id: msg.id,
          ok: true,
          status: "ok",
          data: { id: msg.deviceId, orientation }
        }, event.origin);
      } else if (msg.command === "display.screenshot") {
        event.source.postMessage({
          protocol: "omniemu-iossim-v1", protocolVersion: 1,
          id: msg.id,
          ok: true,
          status: "ok",
          data: {
            id: "shot-ci-1",
            capturedAt: Date.now(),
            dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
            label: msg.label
          }
        }, event.origin);
      }
    });
  </script>
</body>
</html>`,
      });
    });

    await page.goto("/");
    await page.getByRole("button", { name: "New Project" }).click();
    await page.locator("#project-name-input").fill("Simulator CI Project");
    await page.getByRole("button", { name: "Create Project", exact: true }).click();
    await page.getByRole("button", { name: /^Preview$/i }).click();
    await page.getByRole("button", { name: /Device Preview \(iOS Simulator\)/i }).click();

    await expect(page.getByText("iOS Simulation (Web Preview)")).toBeVisible();

    await page.getByLabel("OmniEmu URL").fill("http://127.0.0.1:19876");
    await page.getByRole("button", { name: "Load", exact: true }).click();

    await expect(page.getByTestId("iossim-connection-status")).toHaveText("Connected", { timeout: 10_000 });

    // Mount an allowlisted preview URL
    await page.getByLabel("Preview URL to mount").fill("http://127.0.0.1:8787/demo");
    await page.getByRole("button", { name: /Mount Preview/i }).click();
    const frame = page.frameLocator('[data-testid="omniemu-simulator-iframe"]');
    await expect(frame.locator("#mounted-url")).toHaveText("MOUNTED:http://127.0.0.1:8787/demo");

    // Rotate & screenshot
    await page.getByRole("button", { name: /^Rotate$/i }).click();
    await expect(page.getByText(/landscape-left/i).first()).toBeVisible();
    await page.getByRole("button", { name: /^Screenshot$/i }).click();
    await expect(page.getByTestId("iossim-screenshots-strip")).toBeVisible();

    // Non-allowlisted URL rejected cleanly
    await page.getByLabel("Preview URL to mount").fill("https://evil.example.org/app");
    await page.getByRole("button", { name: /Mount Preview/i }).click();
    await expect(page.getByTestId("iossim-error-banner")).toContainText("Preview URL Outside Allowlist");
  });
});
