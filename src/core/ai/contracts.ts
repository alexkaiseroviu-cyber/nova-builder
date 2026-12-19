export type AIProviderKind =
  | "openai"
  | "anthropic"
  | "google-gemini"
  | "ollama-local"
  | "generic-http";

export type AIProviderAvailability =
  | "ready"
  | "contract-only"
  | "unconfigured"
  | "unavailable";

export interface AIProviderCapabilities {
  streaming: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
  vision: boolean;
  localExecution: boolean;
  requiresApiKey: boolean;
  maxContextTokens?: number;
  notes: string;
}

export interface AIProviderConfig {
  providerId: string;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  /**
   * Credentials are never stored in plain project files.
   * Phase 2 will introduce isolated credential handling.
   */
  credentialRef?: string;
}

export interface AIProviderStatus {
  providerId: string;
  availability: AIProviderAvailability;
  plannedPhase: string;
  summary: string;
  lastCheckedAt?: string;
}

export interface AICompletionMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AICompletionRequest {
  model: string;
  messages: AICompletionMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface AICompletionResponse {
  providerId: string;
  model: string;
  content: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
  };
}

export interface AIConnectionTestResult {
  ok: boolean;
  providerId: string;
  availability: AIProviderAvailability;
  message: string;
  checkedAt: string;
}

export interface AIProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly kind: AIProviderKind;
  readonly defaultModels: readonly string[];
  readonly capabilities: AIProviderCapabilities;
  getStatus(config?: Partial<AIProviderConfig>): AIProviderStatus;
  testConnection(config: AIProviderConfig): Promise<AIConnectionTestResult>;
  generate(
    request: AICompletionRequest,
    config: AIProviderConfig
  ): Promise<AICompletionResponse>;
}

export interface AIProviderCapabilityReport {
  id: string;
  name: string;
  kind: AIProviderKind;
  defaultModels: readonly string[];
  capabilities: AIProviderCapabilities;
  status: AIProviderStatus;
}

export class ProviderNotImplementedError extends Error {
  public readonly providerId: string;
  public readonly plannedPhase: string;

  constructor(providerId: string, plannedPhase: string) {
    super(
      `AI provider "${providerId}" is registered as a Phase 1 contract only. Live inference is scheduled for ${plannedPhase}.`
    );
    this.name = "ProviderNotImplementedError";
    this.providerId = providerId;
    this.plannedPhase = plannedPhase;
  }
}
