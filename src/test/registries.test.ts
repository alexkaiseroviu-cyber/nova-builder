import { describe, expect, it } from "vitest";
import { createDefaultAIProviderRegistry } from "../core/ai/builtinDescriptors";
import {
  type AIProviderAdapter,
  ProviderNotImplementedError,
} from "../core/ai/contracts";
import { DuplicateProviderError } from "../core/ai/registry";
import { createDefaultDeploymentConnectorRegistry } from "../core/deployment/builtinDescriptors";
import { DuplicateDeploymentConnectorError } from "../core/deployment/registry";
import { ProjectService } from "../core/projects/projectService";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";

describe("AIProviderRegistry & capability discovery", () => {
  it("registers all 5 default provider contracts and reports honest Phase 1 status", async () => {
    const registry = createDefaultAIProviderRegistry();
    const reports = registry.discoverCapabilities();

    expect(reports.map((r) => r.id)).toEqual([
      "openai",
      "anthropic",
      "google-gemini",
      "ollama-local",
      "generic-http",
    ]);

    for (const report of reports) {
      expect(report.status.availability).toBe("contract-only");
      expect(report.status.plannedPhase).toBe("Phase 2");
    }

    const ollama = registry.get("ollama-local");
    expect(ollama?.capabilities.localExecution).toBe(true);
    expect(ollama?.capabilities.notes.toLowerCase()).toContain("hardware");

    const openai = registry.get("openai");
    expect(openai).toBeDefined();
    const connResult = await openai!.testConnection({
      providerId: "openai",
      model: "gpt-4.1",
    });
    expect(connResult.ok).toBe(false);
    expect(connResult.availability).toBe("contract-only");

    await expect(
      openai!.generate(
        { model: "gpt-4.1", messages: [{ role: "user", content: "hi" }] },
        { providerId: "openai", model: "gpt-4.1" }
      )
    ).rejects.toThrow(ProviderNotImplementedError);
  });

  it("supports custom adapter registration and blocks duplicate IDs", () => {
    const registry = createDefaultAIProviderRegistry();
    const custom: AIProviderAdapter = {
      id: "custom-lab",
      name: "Custom Lab Gateway",
      kind: "generic-http",
      defaultModels: ["lab-v1"],
      capabilities: {
        streaming: true,
        toolCalling: false,
        structuredOutput: false,
        vision: false,
        localExecution: true,
        requiresApiKey: false,
        notes: "Test custom adapter",
      },
      getStatus: () => ({
        providerId: "custom-lab",
        availability: "ready",
        plannedPhase: "Custom",
        summary: "Ready",
      }),
      testConnection: async () => ({
        ok: true,
        providerId: "custom-lab",
        availability: "ready",
        message: "Connected",
        checkedAt: new Date().toISOString(),
      }),
      generate: async () => ({
        providerId: "custom-lab",
        model: "lab-v1",
        content: "ok",
      }),
    };

    registry.register(custom);
    expect(registry.has("custom-lab")).toBe(true);
    expect(() => registry.register(custom)).toThrow(DuplicateProviderError);
    expect(registry.unregister("custom-lab")).toBe(true);
    expect(registry.has("custom-lab")).toBe(false);
  });
});

describe("DeploymentConnectorRegistry & capability discovery", () => {
  it("registers portable export plus optional cloud connectors without lock-in", async () => {
    const registry = createDefaultDeploymentConnectorRegistry();
    const reports = registry.discoverCapabilities();

    expect(reports.map((r) => r.id)).toEqual([
      "self-hosted-export",
      "vercel",
      "netlify",
      "cloudflare",
    ]);

    const selfHosted = registry.get("self-hosted-export");
    expect(selfHosted?.getStatus().availability).toBe("ready");

    const vercel = registry.get("vercel");
    expect(vercel?.getStatus().availability).toBe("contract-only");
    expect(vercel?.getStatus().plannedPhase).toBe("Phase 9");

    const service = new ProjectService(new MemoryStorageAdapter());
    const project = await service.createProject({
      name: "Deploy Demo",
      templateId: "blank-ts",
    });

    const plan = await selfHosted!.planDeployment(project, {
      connectorId: "self-hosted-export",
      targetName: "my-vps",
    });
    expect(plan.steps.length).toBeGreaterThan(0);

    expect(() => registry.register(vercel!)).toThrow(
      DuplicateDeploymentConnectorError
    );
  });
});
