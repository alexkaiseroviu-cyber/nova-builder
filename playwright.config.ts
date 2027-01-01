import { defineConfig } from "@playwright/test";

const port = 4179;

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.browser\.ts/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  outputDir: process.env.NOVA_BROWSER_ARTIFACTS ?? "/workspace/nova-artifacts/phase13/playwright-output",
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 1400, height: 1000 },
    screenshot: "only-on-failure",
    trace: "off",
  },
  webServer: {
    command: `npm run build && npx vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
