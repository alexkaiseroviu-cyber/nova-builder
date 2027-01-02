// Platform Logging Service - Structured logging with levels and context

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  source: string;
  message: string;
  data?: unknown;
  error?: {
    name: string;
    message: string;
    stack?: string;
  };
}

export interface LoggerOptions {
  minLevel?: LogLevel;
  maxEntries?: number;
  onEntry?: (entry: LogEntry) => void;
}

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export class PlatformLogger {
  private entries: LogEntry[] = [];
  private minLevel: LogLevel;
  private maxEntries: number;
  private onEntry?: (entry: LogEntry) => void;
  private idCounter = 0;

  constructor(options: LoggerOptions = {}) {
    this.minLevel = options.minLevel ?? "info";
    this.maxEntries = options.maxEntries ?? 1000;
    this.onEntry = options.onEntry;
  }

  private shouldLog(level: LogLevel): boolean {
    return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[this.minLevel];
  }

  private createEntry(
    level: LogLevel,
    source: string,
    message: string,
    data?: unknown,
    error?: Error
  ): LogEntry {
    return {
      id: `log-${++this.idCounter}`,
      timestamp: Date.now(),
      level,
      source,
      message,
      ...(data !== undefined ? { data } : {}),
      ...(error
        ? {
            error: {
              name: error.name,
              message: error.message,
              ...(error.stack ? { stack: error.stack } : {}),
            },
          }
        : {}),
    };
  }

  private write(entry: LogEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this.onEntry?.(entry);
  }

  debug(source: string, message: string, data?: unknown): void {
    if (!this.shouldLog("debug")) return;
    this.write(this.createEntry("debug", source, message, data));
  }

  info(source: string, message: string, data?: unknown): void {
    if (!this.shouldLog("info")) return;
    this.write(this.createEntry("info", source, message, data));
  }

  warn(source: string, message: string, data?: unknown): void {
    if (!this.shouldLog("warn")) return;
    this.write(this.createEntry("warn", source, message, data));
  }

  error(source: string, message: string, error?: Error, data?: unknown): void {
    if (!this.shouldLog("error")) return;
    this.write(this.createEntry("error", source, message, data, error));
  }

  getEntries(filter?: { level?: LogLevel; source?: string }): LogEntry[] {
    let result = [...this.entries];
    if (filter?.level) {
      result = result.filter((e) => e.level === filter.level);
    }
    if (filter?.source) {
      result = result.filter((e) => e.source === filter.source);
    }
    return result;
  }

  clear(): void {
    this.entries = [];
  }

  setMinLevel(level: LogLevel): void {
    this.minLevel = level;
  }
}

// Singleton instance
export const platformLogger = new PlatformLogger({
  onEntry: (entry) => {
    // Also publish to event bus for cross-module visibility
    if (entry.level === "error") {
      // Lazy import to avoid circular dependency
      import("../events/eventBus.ts").then(({ platformEvents }) =>
        platformEvents.publish("system.error", {
          source: entry.source,
          error: entry.message,
          ...(entry.error?.stack ? { stack: entry.error.stack } : {}),
        })
      );
    } else if (entry.level === "warn") {
      import("../events/eventBus.ts").then(({ platformEvents }) =>
        platformEvents.publish("system.warning", {
          source: entry.source,
          message: entry.message,
        })
      );
    }
  },
});
