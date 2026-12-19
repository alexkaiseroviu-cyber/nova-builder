import { describe, expect, it, vi } from "vitest";
import { GatewayAIClient } from "../core/ai/gatewayClient";
import { GenerationOrchestrator } from "../core/generation/orchestrator";
import { ProjectService } from "../core/projects/projectService";
import { IndexedDBStorageAdapter } from "../core/storage/indexedDbAdapter";

function uniqueDb(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeSseFetch(jsonPayload: string): typeof fetch {
  const encoder = new TextEncoder();
  const half = Math.floor(jsonPayload.length / 2);
  const part1 = jsonPayload.slice(0, half);
  const part2 = jsonPayload.slice(half);

  return vi.fn<typeof fetch>(async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `event: delta\ndata: ${JSON.stringify({ type: "delta", providerId: "openai", content: part1 })}\n\n`
          )
        );
        controller.enqueue(
          encoder.encode(
            `event: delta\ndata: ${JSON.stringify({ type: "delta", providerId: "openai", content: part2 })}\n\n`
          )
        );
        controller.enqueue(
          encoder.encode(
            `event: done\ndata: ${JSON.stringify({ type: "done", providerId: "openai", model: "gpt-4.1", content: jsonPayload, latencyMs: 50 })}\n\n`
          )
        );
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  });
}

describe("Phase 3 GenerationOrchestrator — IndexedDB persistence, atomic apply & rollback", () => {
  it("streams a plan, applies create/update/delete atomically, persists across reload, and rolls back cleanly", async () => {
    const dbName = uniqueDb("nova-phase3");
    const storage1 = new IndexedDBStorageAdapter(dbName);
    const projectService1 = new ProjectService(storage1);

    const project = await projectService1.createProject({
      name: "Orbit App",
      templateId: "react-web",
    });
    const originalAppContent = project.files.find((f) => f.path === "src/App.tsx")!.content;
    const originalReadmeContent = project.files.find((f) => f.path === "README.md")!.content;

    const planJson = JSON.stringify({
      summary: "Add Greeting component, update App.tsx, remove README",
      architectureNotes: ["Extracted Greeting into src/Greeting.tsx"],
      operations: [
        {
          action: "create",
          path: "src/Greeting.tsx",
          content: "export const Greeting = () => <p>Hello Orbit</p>;",
        },
        {
          action: "update",
          path: "src/App.tsx",
          content: 'import { Greeting } from "./Greeting"; export function App() { return <Greeting />; }',
        },
        {
          action: "delete",
          path: "README.md",
        },
      ],
    });

    const gatewayClient = new GatewayAIClient("", makeSseFetch(planJson));
    const orchestrator1 = new GenerationOrchestrator(storage1, gatewayClient);

    const chunks: string[] = [];
    const planned = await orchestrator1.generatePlan(
      {
        projectId: project.id,
        prompt: "Add a Greeting component",
        activeFilePath: "src/App.tsx",
        providerId: "openai",
        model: "gpt-4.1",
      },
      { onDelta: (chunk) => chunks.push(chunk) }
    );

    expect(chunks.length).toBe(2);
    expect(planned.status).toBe("planned");
    expect(planned.operations).toHaveLength(3);
    expect(planned.diffSummaries).toHaveLength(3);

    // Project must NOT be mutated before explicit apply
    const beforeApply = await projectService1.getProject(project.id);
    expect(beforeApply?.files.some((f) => f.path === "src/Greeting.tsx")).toBe(false);

    // Apply atomically
    const { project: appliedProject, record: appliedRecord } =
      await orchestrator1.applyGeneration(planned.id);
    expect(appliedRecord.status).toBe("applied");
    expect(appliedProject.files.some((f) => f.path === "src/Greeting.tsx")).toBe(true);
    expect(appliedProject.files.some((f) => f.path === "README.md")).toBe(false);
    expect(
      appliedProject.files.find((f) => f.path === "src/App.tsx")?.content
    ).toContain("Greeting");

    await storage1.close();

    // Simulate reload with fresh IndexedDBStorageAdapter
    const storage2 = new IndexedDBStorageAdapter(dbName);
    const orchestrator2 = new GenerationOrchestrator(storage2, gatewayClient);
    const history = await orchestrator2.listHistory(project.id);
    expect(history).toHaveLength(1);
    expect(history[0]?.status).toBe("applied");

    // Rollback atomically
    const { project: restoredProject, record: rolledBackRecord } =
      await orchestrator2.rollbackGeneration(appliedRecord.id);
    expect(rolledBackRecord.status).toBe("rolled_back");
    expect(restoredProject.files.some((f) => f.path === "src/Greeting.tsx")).toBe(false);
    expect(restoredProject.files.find((f) => f.path === "src/App.tsx")?.content).toBe(
      originalAppContent
    );
    expect(restoredProject.files.find((f) => f.path === "README.md")?.content).toBe(
      originalReadmeContent
    );

    // Deleting project cleans up generation history
    const projectService2 = new ProjectService(storage2);
    await projectService2.deleteProject(project.id);
    expect(await orchestrator2.listHistory(project.id)).toHaveLength(0);

    await storage2.close();
  });

  it("records failed generations without mutating project files", async () => {
    const dbName = uniqueDb("nova-phase3-fail");
    const storage = new IndexedDBStorageAdapter(dbName);
    const projectService = new ProjectService(storage);
    const project = await projectService.createProject({
      name: "Safe App",
      templateId: "blank-ts",
    });

    const badClient = new GatewayAIClient("", makeSseFetch("not valid json"));
    const orchestrator = new GenerationOrchestrator(storage, badClient);

    const rec = await orchestrator.generatePlan({
      projectId: project.id,
      prompt: "Break things",
      providerId: "openai",
      model: "gpt-4.1",
    });

    expect(rec.status).toBe("failed");
    expect(rec.error).toContain("valid JSON");

    const unchanged = await projectService.getProject(project.id);
    expect(unchanged?.files.length).toBe(project.files.length);

    await storage.close();
  });
});
