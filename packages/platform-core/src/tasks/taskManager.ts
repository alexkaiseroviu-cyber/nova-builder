// Platform Task Manager - Background task execution and management

export type TaskStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface Task<T = unknown> {
  id: string;
  name: string;
  status: TaskStatus;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  progress?: number; // 0-100
  result?: T;
  error?: string;
  cancellable: boolean;
}

export interface TaskOptions {
  cancellable?: boolean;
  onProgress?: (progress: number) => void;
  onComplete?: (result: unknown) => void;
  onError?: (error: Error) => void;
}

type TaskListener = (tasks: Task[]) => void;

export class TaskManager {
  private tasks = new Map<string, Task>();
  private listeners = new Set<TaskListener>();
  private cancelControllers = new Map<string, AbortController>();
  private idCounter = 0;

  subscribe(listener: TaskListener): () => void {
    this.listeners.add(listener);
    listener(this.getTasks());
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const snapshot = this.getTasks();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  async run<T>(
    name: string,
    taskFn: (signal: AbortSignal, onProgress: (progress: number) => void) => Promise<T>,
    options: TaskOptions = {}
  ): Promise<Task<T>> {
    const id = `task-${++this.idCounter}`;
    const controller = new AbortController();

    const task: Task<T> = {
      id,
      name,
      status: "pending",
      createdAt: Date.now(),
      cancellable: options.cancellable ?? true,
    };

    this.tasks.set(id, task as Task);
    this.cancelControllers.set(id, controller);
    this.notify();

    try {
      task.status = "running";
      task.startedAt = Date.now();
      this.notify();

      const result = await taskFn(controller.signal, (progress) => {
        task.progress = progress;
        options.onProgress?.(progress);
        this.notify();
      });

      task.status = "completed";
      task.completedAt = Date.now();
      task.result = result;
      task.progress = 100;
      options.onComplete?.(result);
      this.notify();
      return task;
    } catch (error) {
      if (controller.signal.aborted) {
        task.status = "cancelled";
      } else {
        task.status = "failed";
        task.error = error instanceof Error ? error.message : String(error);
        options.onError?.(error instanceof Error ? error : new Error(String(error)));
      }
      task.completedAt = Date.now();
      this.notify();
      throw error;
    } finally {
      this.cancelControllers.delete(id);
    }
  }

  cancel(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task || !task.cancellable) return false;

    const controller = this.cancelControllers.get(id);
    if (controller) {
      controller.abort();
      task.status = "cancelled";
      task.completedAt = Date.now();
      this.cancelControllers.delete(id);
      this.notify();
      return true;
    }
    return false;
  }

  cancelAll(): void {
    for (const [id, task] of this.tasks) {
      if (task.status === "running" && task.cancellable) {
        this.cancel(id);
      }
    }
  }

  getTask(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  getTasks(filter?: { status?: TaskStatus }): Task[] {
    let result = Array.from(this.tasks.values());
    if (filter?.status) {
      result = result.filter((t) => t.status === filter.status);
    }
    return result.sort((a, b) => b.createdAt - a.createdAt);
  }

  getRunningCount(): number {
    return Array.from(this.tasks.values()).filter((t) => t.status === "running").length;
  }

  remove(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;
    if (task.status === "running") return false;
    this.tasks.delete(id);
    this.notify();
    return true;
  }

  clearCompleted(): void {
    for (const [id, task] of this.tasks) {
      if (task.status === "completed" || task.status === "failed" || task.status === "cancelled") {
        this.tasks.delete(id);
      }
    }
    this.notify();
  }
}

// Singleton instance
export const platformTasks = new TaskManager();
