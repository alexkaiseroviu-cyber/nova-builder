export type AIProviderKind =
  | "openai"
  | "anthropic"
  | "gemini"
  | "ollama"
  | "generic-http";

export type AIProviderAvailability =
  | "ready"
  | "unconfigured"
  | "unavailable"
  | "gateway-offline";

export type NovaProviderErrorCategory =
  | "configuration_error"
  | "missing_credential"
  | "authentication_error"
  | "rate_limit"
  | "provider_unavailable"
  | "timeout"
  | "invalid_request"
  | "model_unavailable"
  | "streaming_error"
  | "unknown_provider_error";

export interface NovaProviderErrorPayload {
  category: NovaProviderErrorCategory;
  message: string;
  providerId: string;
  statusCode?: number;
  retryable: boolean;
  details?: string;
}

export class NovaProviderError extends Error {
  public readonly category: NovaProviderErrorCategory;
  public readonly providerId: string;
  public readonly statusCode?: number;
  public readonly retryable: boolean;
  public readonly details?: string;

  constructor(payload: NovaProviderErrorPayload) {
    super(payload.message);
    this.name = "NovaProviderError";
    this.category = payload.category;
    this.providerId = payload.providerId;
    this.statusCode = payload.statusCode;
    this.retryable = payload.retryable;
    this.details = payload.details;
  }

  public toJSON(): NovaProviderErrorPayload {
    return {
      category: this.category,
      message: this.message,
      providerId: this.providerId,
      statusCode: this.statusCode,
      retryable: this.retryable,
      details: this.details,
    };
  }
}

export interface AIProviderCapabilities {
  streaming: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
  vision: boolean;
  localExecution: boolean;
  requiresApiKey: boolean;
  supportsCustomEndpoint: boolean;
  supportsModelDiscovery: boolean;
  maxContextTokens?: number;
  notes: string;
}

export type GenericHttpAuthMode = "none" | "bearer_env" | "header_env";
export type GenericHttpRequestFormat =
  | "openai_chat"
  | "json_prompt"
  | "custom_template";
export type GenericHttpStreamFormat = "none" | "sse_openai" | "ndjson";

export interface GenericHttpProviderConfig {
  baseUrl: string;
  method: "POST" | "PUT";
  headers: Record<string, string>;
  authMode: GenericHttpAuthMode;
  authHeaderName?: string;
  credentialEnvVar?: string;
  requestFormat: GenericHttpRequestFormat;
  customBodyTemplate?: string;
  responsePath: string;
  streamFormat: GenericHttpStreamFormat;
}

export interface AIProviderConfig {
  providerId: string;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  genericHttp?: GenericHttpProviderConfig;
}

export interface AIProviderStatus {
  providerId: string;
  availability: AIProviderAvailability;
  credentialConfigured: boolean;
  credentialEnvVar?: string;
  summary: string;
  lastCheckedAt?: string;
}

export interface AICompletionMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AICompletionRequest {
  providerId: string;
  model: string;
  messages: AICompletionMessage[];
  temperature?: number;
  maxTokens?: number;
  baseUrl?: string;
  timeoutMs?: number;
  genericHttp?: GenericHttpProviderConfig;
}

export interface AICompletionUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface AICompletionResponse {
  providerId: string;
  model: string;
  content: string;
  finishReason?: string;
  usage?: AICompletionUsage;
  latencyMs?: number;
}

export interface AIConnectionTestResult {
  ok: boolean;
  providerId: string;
  availability: AIProviderAvailability;
  message: string;
  latencyMs?: number;
  discoveredModels?: string[];
  error?: NovaProviderErrorPayload;
  checkedAt: string;
}

export type NovaStreamEvent =
  | {
      type: "start";
      providerId: string;
      model: string;
      startedAt: string;
    }
  | {
      type: "delta";
      providerId: string;
      content: string;
    }
  | {
      type: "done";
      providerId: string;
      model: string;
      content: string;
      finishReason?: string;
      usage?: AICompletionUsage;
      latencyMs: number;
    }
  | {
      type: "error";
      providerId: string;
      error: NovaProviderErrorPayload;
    };

export interface AIProviderCapabilityReport {
  id: string;
  name: string;
  kind: AIProviderKind;
  defaultModels: readonly string[];
  defaultBaseUrl?: string;
  credentialEnvVar?: string;
  capabilities: AIProviderCapabilities;
  status: AIProviderStatus;
}

export interface AIProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly kind: AIProviderKind;
  readonly defaultModels: readonly string[];
  readonly defaultBaseUrl?: string;
  readonly credentialEnvVar?: string;
  readonly capabilities: AIProviderCapabilities;
  getStatus(config?: Partial<AIProviderConfig>): AIProviderStatus;
  testConnection(
    config: AIProviderConfig,
    signal?: AbortSignal
  ): Promise<AIConnectionTestResult>;
  generate(
    request: AICompletionRequest,
    signal?: AbortSignal
  ): Promise<AICompletionResponse>;
  stream?(
    request: AICompletionRequest,
    onEvent: (event: NovaStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void>;
}
