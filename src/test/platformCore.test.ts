import { describe, expect, it, vi } from "vitest";
import {
  PlatformEventBus,
  PlatformLogger,
  NotificationService,
  TaskManager,
  type PlatformEvent,
} from "@nova/platform-core";

describe("PlatformEventBus", () => {
  it("publishes and subscribes to events", async () => {
    const bus = new PlatformEventBus();
    const handler = vi.fn();

    const unsubscribe = bus.subscribe("project.created", handler);
    await bus.publish("project.created", { projectId: "p1", name: "Test Project" });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "project.created",
        payload: { projectId: "p1", name: "Test Project" },
      })
    );

    unsubscribe();
    await bus.publish("project.created", { projectId: "p2", name: "Another" });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("maintains event history", async () => {
    const bus = new PlatformEventBus();

    await bus.publish("project.created", { projectId: "p1", name: "Test" });
    await bus.publish("vm.machine.created", { machineId: "m1", name: "VM1" });

    const history = bus.getHistory();
    expect(history).toHaveLength(2);

    const projectEvents = bus.getHistory("project.created");
    expect(projectEvents).toHaveLength(1);
  });

  it("handles multiple subscribers", async () => {
    const bus = new PlatformEventBus();
    const handler1 = vi.fn();
    const handler2 = vi.fn();

    bus.subscribe("system.info", handler1);
    bus.subscribe("system.info", handler2);

    await bus.publish("system.info", { source: "test", message: "Hello" });

    expect(handler1).toHaveBeenCalledTimes(1);
    expect(handler2).toHaveBeenCalledTimes(1);
  });
});

describe("PlatformLogger", () => {
  it("logs messages with correct levels", () => {
    const entries: unknown[] = [];
    const logger = new PlatformLogger({
      minLevel: "debug",
      onEntry: (entry) => entries.push(entry),
    });

    logger.debug("test", "Debug message");
    logger.info("test", "Info message");
    logger.warn("test", "Warning message");
    logger.error("test", "Error message");

    expect(entries).toHaveLength(4);
  });

  it("filters by minimum level", () => {
    const entries: unknown[] = [];
    const logger = new PlatformLogger({
      minLevel: "warn",
      onEntry: (entry) => entries.push(entry),
    });

    logger.debug("test", "Debug message");
    logger.info("test", "Info message");
    logger.warn("test", "Warning message");
    logger.error("test", "Error message");

    expect(entries).toHaveLength(2);
  });

  it("retrieves log entries", () => {
    const logger = new PlatformLogger({ minLevel: "debug" });

    logger.info("source1", "Message 1");
    logger.error("source2", "Message 2");

    const all = logger.getEntries();
    expect(all).toHaveLength(2);

    const errors = logger.getEntries({ level: "error" });
    expect(errors).toHaveLength(1);

    const source1 = logger.getEntries({ source: "source1" });
    expect(source1).toHaveLength(1);
  });
});

describe("NotificationService", () => {
  it("shows and retrieves notifications", () => {
    const service = new NotificationService();

    const id = service.info("Test", "Test message");
    const notifications = service.getNotifications();

    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.id).toBe(id);
    expect(notifications[0]?.type).toBe("info");
  });

  it("tracks unread count", () => {
    const service = new NotificationService();

    service.info("Test 1", "Message 1");
    service.warning("Test 2", "Message 2");

    expect(service.getUnreadCount()).toBe(2);

    const notifications = service.getNotifications();
    service.markRead(notifications[0]!.id);

    expect(service.getUnreadCount()).toBe(1);
  });

  it("dismisses notifications", () => {
    const service = new NotificationService();

    const id = service.info("Test", "Message");
    service.dismiss(id);

    expect(service.getNotifications()).toHaveLength(0);
  });

  it("notifies subscribers", () => {
    const service = new NotificationService();
    const listener = vi.fn();

    service.subscribe(listener);
    service.info("Test", "Message");

    expect(listener).toHaveBeenCalled();
  });
});

describe("TaskManager", () => {
  it("runs tasks and tracks status", async () => {
    const manager = new TaskManager();

    const task = await manager.run("Test Task", async () => {
      return "result";
    });

    expect(task.status).toBe("completed");
    expect(task.result).toBe("result");
  });

  it("handles task errors", async () => {
    const manager = new TaskManager();

    await expect(
      manager.run("Failing Task", async () => {
        throw new Error("Task failed");
      })
    ).rejects.toThrow("Task failed");

    const tasks = manager.getTasks({ status: "failed" });
    expect(tasks).toHaveLength(1);
  });

  it("supports progress updates", async () => {
    const manager = new TaskManager();
    const progressUpdates: number[] = [];

    await manager.run(
      "Progress Task",
      async (_signal, onProgress) => {
        onProgress(25);
        onProgress(50);
        onProgress(100);
        return "done";
      },
      {
        onProgress: (p) => progressUpdates.push(p),
      }
    );

    expect(progressUpdates).toEqual([25, 50, 100]);
  });

  it("supports task cancellation", async () => {
    const manager = new TaskManager();
    let rejectTask: ((reason?: unknown) => void) | undefined;

    const taskPromise = manager.run(
      "Cancellable Task",
      async (signal) => {
        return new Promise((_resolve, reject) => {
          rejectTask = reject;
          signal.addEventListener("abort", () => {
            reject(new Error("Aborted"));
          });
        });
      }
    ).catch((e) => e);

    // Wait for task to start
    await new Promise((r) => setTimeout(r, 10));

    const tasks = manager.getTasks({ status: "running" });
    expect(tasks).toHaveLength(1);

    const cancelled = manager.cancel(tasks[0]!.id);
    expect(cancelled).toBe(true);

    const result = await taskPromise;
    const task = manager.getTask(tasks[0]!.id);
    expect(task?.status).toBe("cancelled");
  });
});
