export type PluginRuntimeErrorCode =
  | "RUNTIME_ERROR"
  | "CAPABILITY_DENIED"
  | "EXECUTION_TIMEOUT"
  | "EXECUTION_CANCELLED"
  | "RESOURCE_LIMIT_EXCEEDED"
  | "SANDBOX_VIOLATION"
  | "COMPATIBILITY_ERROR"
  | "LIFECYCLE_ERROR"
  | "COMMAND_NOT_FOUND";

export class PluginRuntimeError extends Error {
  public readonly code: PluginRuntimeErrorCode;
  public readonly pluginId: string;

  constructor(
    code: PluginRuntimeErrorCode,
    pluginId: string,
    message: string
  ) {
    super(message);
    this.name = "PluginRuntimeError";
    this.code = code;
    this.pluginId = pluginId;
  }
}

export class PluginCapabilityDeniedError extends PluginRuntimeError {
  public readonly capability: string;

  constructor(pluginId: string, capability: string, reason: string) {
    super("CAPABILITY_DENIED", pluginId, reason);
    this.name = "PluginCapabilityDeniedError";
    this.capability = capability;
  }
}

export class PluginTimeoutError extends PluginRuntimeError {
  public readonly timeoutMs: number;

  constructor(pluginId: string, timeoutMs: number) {
    super(
      "EXECUTION_TIMEOUT",
      pluginId,
      `Plugin "${pluginId}" exceeded the ${timeoutMs}ms execution timeout and was terminated.`
    );
    this.name = "PluginTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class PluginCancelledError extends PluginRuntimeError {
  constructor(pluginId: string, reason = "Execution was cancelled.") {
    super("EXECUTION_CANCELLED", pluginId, reason);
    this.name = "PluginCancelledError";
  }
}

export class PluginResourceLimitError extends PluginRuntimeError {
  constructor(pluginId: string, message: string) {
    super("RESOURCE_LIMIT_EXCEEDED", pluginId, message);
    this.name = "PluginResourceLimitError";
  }
}

export class PluginSandboxError extends PluginRuntimeError {
  constructor(pluginId: string, message: string) {
    super("SANDBOX_VIOLATION", pluginId, message);
    this.name = "PluginSandboxError";
  }
}

export class PluginCompatibilityError extends PluginRuntimeError {
  constructor(pluginId: string, message: string) {
    super("COMPATIBILITY_ERROR", pluginId, message);
    this.name = "PluginCompatibilityError";
  }
}

export class PluginLifecycleError extends PluginRuntimeError {
  constructor(pluginId: string, message: string) {
    super("LIFECYCLE_ERROR", pluginId, message);
    this.name = "PluginLifecycleError";
  }
}
