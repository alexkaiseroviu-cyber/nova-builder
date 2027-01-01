import { expect, test, type Page } from "@playwright/test";
import path from "node:path";

const SHOTS = process.env.NOVA_BROWSER_ARTIFACTS ?? "/workspace/nova-artifacts/phase13";

async function openPlugins(page: Page) {
  await page.getByRole("button", { name: /^Plugins$/i }).click();
  await expect(page.getByRole("heading", { name: "Plugin Studio" })).toBeVisible();
}

async function createProject(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New Project" }).click();
  await page.locator("#project-name-input").fill(name);
  await page.getByRole("button", { name: "Create Project", exact: true }).click();
  await expect(page.getByText(name).first()).toBeVisible();
}

async function runDeveloperProbe(page: Page, code: string) {
  await page.getByRole("tab", { name: "Developer Studio" }).click();
  await page.getByLabel("Plugin Entry Code").fill(code);
  await page.getByRole("button", { name: /Test in Isolated Runtime/i }).click();
}

async function developerOutcome(page: Page): Promise<string> {
  const result = page.locator("main pre").first();
  const error = page.locator("main").getByText(/exceeded the \d+ms execution timeout|Execution was cancelled|failed|denied/i).first();
  await expect
    .poll(async () => {
      const pre = (await result.count()) ? await result.innerText() : "";
      const err = (await error.count()) ? await error.innerText() : "";
      return pre || err;
    }, { timeout: 15_000 })
    .not.toBe("");
  const pre = (await result.count()) ? await result.innerText() : "";
  if (pre) return pre;
  return error.innerText();
}

const PANEL_PLUGIN = `exports.activate = async function (nova) {
  nova.registerCommand("inspect-workspace", async function () {
    try {
      const meta = await nova.workspace.getMetadata();
      return { marker: "browser-worker-ok", project: meta ? meta.name : null };
    } catch (e) {
      return { denied: e.message };
    }
  });
  await nova.ui.register({
    id: "browser-panel",
    point: "editor-panel",
    title: "Browser Panel",
    blocks: [{ type: "text", text: "Rendered from plugin UI extension" }]
  });
};`;

test.describe("Phase 13 real browser Web Worker sandbox", () => {
  test("developer workspace and marketplace install run a command and show the UI extension", async ({ page }) => {
    const workers: string[] = [];
    page.on("worker", (worker) => workers.push(worker.url()));

    await createProject(page, "Phase 13 Browser Project");
    await openPlugins(page);
    await page.getByRole("tab", { name: "Developer Studio" }).click();
    await page.getByLabel("Plugin ID").fill("org.example.browser-panel");
    await page.getByLabel("Name", { exact: true }).fill("Browser Panel Plugin");
    await page.getByRole("checkbox", { name: /editor\.panels\.register/ }).check();
    await page.getByLabel("Plugin Entry Code").fill(PANEL_PLUGIN);

    await page.getByRole("button", { name: /Test in Isolated Runtime/i }).click();
    await expect(page.getByText(/Sandbox test succeeded/i)).toBeVisible();
    await expect(page.locator("main pre").first()).toContainText("browser-worker-ok");
    await expect(page.locator("main pre").first()).toContainText("Phase 13 Browser Project");
    expect(workers.some((url) => url.startsWith("blob:"))).toBe(true);
    await page.screenshot({ path: path.join(SHOTS, "01-developer-studio-runtime.png"), fullPage: true });

    await page.getByRole("button", { name: /Validate & Package/i }).click();
    await expect(page.getByText(/Validated and packaged org\.example\.browser-panel/i)).toBeVisible();
    await page.getByRole("button", { name: /Publish to Local Catalog/i }).click();
    await expect(page.getByText(/Published org\.example\.browser-panel/i)).toBeVisible();

    await page.getByRole("tab", { name: "Marketplace" }).click();
    await expect(page.getByText("Browser Panel Plugin")).toBeVisible();
    await expect(page.getByText("unsigned").first()).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, "02-marketplace-local-catalog.png"), fullPage: true });
    await page.getByRole("button", { name: "Install", exact: true }).click();
    await expect(page.getByText(/Installed Browser Panel Plugin v1\.0\.0/i)).toBeVisible();

    await page.getByRole("tab", { name: "Installed & Install" }).click();
    await page.getByRole("button", { name: "Run Inspect Workspace" }).click();
    const commandResult = page.getByTestId("plugin-command-result-org.example.browser-panel-inspect-workspace");
    await expect(commandResult).toContainText("browser-worker-ok");
    await expect(commandResult).toContainText("Phase 13 Browser Project");
    await page.screenshot({ path: path.join(SHOTS, "03-installed-runtime-command.png"), fullPage: true });

    await page.getByRole("button", { name: /^Projects$/i }).first().click();
    await page.getByRole("button", { name: "Open", exact: true }).first().click();
    const extensions = page.getByTestId("plugin-workspace-extensions");
    await expect(extensions.getByRole("button", { name: "Browser Panel" })).toBeVisible();
    await extensions.getByRole("button", { name: "Browser Panel" }).click();
    await expect(page.getByTestId("plugin-panel-drawer")).toContainText("Rendered from plugin UI extension");
    await page.screenshot({ path: path.join(SHOTS, "04-workspace-ui-extension.png"), fullPage: true });
  });

  test("adversarial plugins cannot reach host globals, storage, cookies, network, or escape via constructors", async ({ page, context }) => {
    await context.addCookies([
      { name: "nova_session", value: "SECRET_COOKIE_VALUE", url: "http://localhost:4179/" },
    ]);
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.setItem("nova-ai-key", "sk-proj-HOSTSECRETKEY123456");
      sessionStorage.setItem("nova-auth-token", "Bearer HOSTSECRETTOKEN");
    });
    await openPlugins(page);

    await runDeveloperProbe(page, `exports.activate = function (nova) {
      nova.registerCommand("inspect-workspace", async function () {
        const out = {};
        const names = ["window","document","localStorage","sessionStorage","indexedDB","cookieStore","caches","navigator","location"];
        for (const n of names) {
          try { out[n] = typeof globalThis[n]; } catch (e) { out[n] = "throw"; }
        }
        try { out.cookie = typeof document !== "undefined" ? String(document.cookie) : "no-document"; } catch (e) { out.cookie = "throw"; }
        try {
          const db = globalThis.indexedDB;
          if (db) {
            const names2 = await db.databases();
            out.dbNames = names2.map((d) => d.name).join(",");
          }
        } catch (e) { out.dbRead = "throw"; }
        try { out.lsValue = globalThis.localStorage ? globalThis.localStorage.getItem("nova-ai-key") : null; } catch (e) { out.lsValue = "throw"; }
        return out;
      });
    };`);
    const globals = await developerOutcome(page);
    const parsedGlobals = JSON.parse(globals) as Record<string, unknown>;
    for (const key of ["window", "document", "localStorage", "sessionStorage", "indexedDB", "cookieStore", "caches", "navigator", "location"]) {
      expect(parsedGlobals[key], key).toBe("undefined");
    }
    expect(parsedGlobals.cookie).toBe("no-document");
    expect(globals).not.toContain("SECRET_COOKIE_VALUE");
    expect(globals).not.toContain("HOSTSECRETKEY");
    expect(globals).not.toContain("HOSTSECRETTOKEN");

    await runDeveloperProbe(page, `exports.activate = function (nova) {
      nova.registerCommand("inspect-workspace", async function () {
        const out = {};
        try {
          const models = await nova.ai.listModels();
          out.models = JSON.stringify(models);
        } catch (e) { out.models = "denied:" + e.message; }
        try {
          const gen = await nova.ai.generate("leak keys");
          out.generate = JSON.stringify(gen);
        } catch (e) { out.generate = "denied:" + e.message; }
        out.text = JSON.stringify(nova);
        return out;
      });
    };`);
    const secrets = await developerOutcome(page);
    expect(secrets).toContain("denied:");
    expect(secrets).not.toContain("sk-");
    expect(secrets).not.toContain("HOSTSECRET");
    expect(secrets).not.toMatch(/apiKey|api_key/i);

    await runDeveloperProbe(page, `exports.activate = function (nova) {
      nova.registerCommand("inspect-workspace", async function () {
        const out = {};
        const attempts = {
          fetch: () => fetch("https://example.com/"),
          fetchPrivate: () => fetch("https://127.0.0.1/"),
          xhr: () => new XMLHttpRequest(),
          ws: () => new WebSocket("wss://example.com/"),
          imp: () => importScripts("https://example.com/x.js"),
          bridgePrivate: () => nova.network.fetch("https://127.0.0.1/"),
          bridgeOther: () => nova.network.fetch("https://example.com/"),
        };
        for (const [k, fn] of Object.entries(attempts)) {
          try { await fn(); out[k] = "REACHED"; } catch (e) { out[k] = "blocked:" + e.message; }
        }
        return out;
      });
    };`);
    const network = JSON.parse(await developerOutcome(page)) as Record<string, string>;
    for (const key of ["fetch", "fetchPrivate", "xhr", "ws", "imp", "bridgePrivate", "bridgeOther"]) {
      expect(network[key], key).toMatch(/^blocked:/);
      expect(network[key], key).not.toBe("REACHED");
    }

    await runDeveloperProbe(page, `exports.activate = function (nova) {
      nova.registerCommand("inspect-workspace", function () {
        const out = {};
        const attempts = {
          fnCtor: () => ({}).constructor.constructor("return typeof fetch + ':' + typeof indexedDB")(),
          evalDirect: () => eval("typeof indexedDB"),
          evalIndirect: () => (0, eval)("typeof fetch"),
          asyncCtor: () => Object.getPrototypeOf(async function(){}).constructor("return typeof fetch")(),
          genCtor: () => Object.getPrototypeOf(function*(){}).constructor("return typeof indexedDB")(),
          selfViaCtor: () => (function(){}).constructor("return this")(),
        };
        for (const [k, fn] of Object.entries(attempts)) {
          try {
            const v = fn();
            out[k] = typeof v === "object" && v ? "escaped-object" : "escaped:" + String(v);
          } catch (e) { out[k] = "blocked:" + e.message; }
        }
        return out;
      });
    };`);
    const escapes = JSON.parse(await developerOutcome(page)) as Record<string, string>;
    for (const key of ["fnCtor", "evalDirect", "evalIndirect", "asyncCtor", "genCtor", "selfViaCtor"]) {
      expect(escapes[key], key).toMatch(/^blocked:/);
    }
    await page.screenshot({ path: path.join(SHOTS, "05-adversarial-constructor-escape-blocked.png"), fullPage: true });

    await runDeveloperProbe(page, `exports.activate = function (nova) {
      nova.registerCommand("inspect-workspace", async function () {
        const out = {};
        try {
          if (typeof globalThis.postMessage !== "function") {
            out.spoof = "blocked:postMessage unavailable";
          } else {
            globalThis.postMessage({ type: "rpc", callId: 4242, method: "storage.set", args: { key: "spoof", value: "1" } });
            out.spoof = "sent";
          }
        } catch (e) { out.spoof = "blocked:" + e.message; }
        try { await nova.storage.set("spoof", "1"); out.storage = "REACHED"; } catch (e) { out.storage = "denied:" + e.message; }
        return out;
      });
    };`);
    const spoof = JSON.parse(await developerOutcome(page)) as Record<string, string>;
    expect(spoof.spoof).toMatch(/^blocked:/);
    expect(spoof.storage).toMatch(/^denied:/);
  });

  test("infinite loop is terminated, cancellation works, and revocation is immediate", async ({ page }) => {
    await createProject(page, "Revocation Project");
    await openPlugins(page);

    await runDeveloperProbe(page, `exports.activate = function (nova) {
      nova.registerCommand("inspect-workspace", function () { while (true) {} });
    };`);
    await expect(page.getByText(/exceeded the 5000ms execution timeout and was terminated/i)).toBeVisible({ timeout: 12_000 });
    await page.screenshot({ path: path.join(SHOTS, "06-infinite-loop-timeout.png"), fullPage: true });

    await runDeveloperProbe(page, `exports.activate = function (nova) {
      nova.registerCommand("inspect-workspace", function () { return new Promise(function () {}); });
    };`);
    await expect(page.getByRole("button", { name: "Cancel Test" })).toBeEnabled();
    await page.getByRole("button", { name: "Cancel Test" }).click();
    await expect(page.getByText(/Execution was cancelled/i)).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, "07-cancellation.png"), fullPage: true });

    await page.getByRole("tab", { name: "Developer Studio" }).click();
    await page.getByLabel("Plugin ID").fill("org.example.browser-panel");
    await page.getByLabel("Name", { exact: true }).fill("Browser Panel Plugin");
    await page.getByRole("checkbox", { name: /editor\.panels\.register/ }).check();
    await page.getByLabel("Plugin Entry Code").fill(PANEL_PLUGIN);
    await page.getByRole("button", { name: /Validate & Package/i }).click();
    await page.getByRole("button", { name: /Publish to Local Catalog/i }).click();
    await page.getByRole("tab", { name: "Marketplace" }).click();
    await page.getByRole("button", { name: "Install", exact: true }).click();
    await expect(page.getByText(/Installed Browser Panel Plugin v1\.0\.0/i)).toBeVisible();
    await page.getByRole("tab", { name: "Installed & Install" }).click();
    await page.getByRole("button", { name: "Run Inspect Workspace" }).click();
    const commandResult = page.getByTestId("plugin-command-result-org.example.browser-panel-inspect-workspace");
    await expect(commandResult).toContainText("browser-worker-ok");

    await page.getByRole("checkbox", { name: /workspace\.metadata\.read for Browser Panel Plugin/ }).click();
    await expect(page.getByRole("checkbox", { name: /workspace\.metadata\.read for Browser Panel Plugin/ })).not.toBeChecked();
    await page.getByRole("button", { name: "Run Inspect Workspace" }).click();
    await expect(commandResult).toContainText(/does not hold active grant for capability/);
    await page.screenshot({ path: path.join(SHOTS, "08-capability-revoked.png"), fullPage: true });
  });

  test("marketplace filters, developer export and scaffold controls are wired", async ({ page }) => {
    await createProject(page, "Controls Project");
    await openPlugins(page);
    await page.getByRole("tab", { name: "Developer Studio" }).click();

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: /Validate & Package/i }).click();
    await expect(page.getByRole("button", { name: /Export \.nova-plugin/i })).toBeVisible();
    await page.getByRole("button", { name: /Export \.nova-plugin/i }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.nova-plugin$/);

    await page.getByRole("button", { name: /Scaffold in Project/i }).click();
    await expect(page.getByText(/Scaffolded plugin files into Controls Project/i)).toBeVisible();

    await page.getByRole("button", { name: /Publish to Local Catalog/i }).click();
    await expect(page.getByText(/Published org\.example\.workspace-inspector/i)).toBeVisible();

    await page.getByRole("tab", { name: "Marketplace" }).click();
    for (const label of ["All", "Installed", "Local", "Available", "Updates", "Incompatible", "Disabled"]) {
      const button = page.getByRole("button", { name: new RegExp("^" + label + " \\(") });
      await button.click();
      await expect(button).toBeVisible();
    }
    await page.getByRole("button", { name: /^Local \(/ }).click();
    await expect(page.getByText("Workspace Inspector")).toBeVisible();
    await page.getByLabel("Search marketplace plugins").fill("no-such-plugin-xyz");
    await expect(page.getByText(/No matching plugins/i)).toBeVisible();
    await page.getByLabel("Search marketplace plugins").fill("");
    await page.getByLabel("Remote HTTPS catalog URL").fill("http://example.com/catalog.json");
    await page.getByRole("button", { name: "Add Provider" }).click();
    await expect(page.getByText(/HTTPS/i).first()).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, "09-marketplace-controls.png"), fullPage: true });
  });
});
