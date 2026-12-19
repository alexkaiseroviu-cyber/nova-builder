import {
  type AICompletionRequest,
  type AICompletionResponse,
  type AIConnectionTestResult,
  type AIProviderAdapter,
  type AIProviderCapabilities,
  type AIProviderConfig,
  type AIProviderKind,
  type AIProviderStatus,
  ProviderNotImplementedError,
} from "./contracts";
import { AIProviderRegistry } from "./registry";

interface ContractProviderDescriptor {
  id: string;
  name: string;
  kind: AIProviderKind;
  defaultModels: readonly string[];
  capabilities: AIProviderCapabilities;
  plannedPhase: string;
  statusSummary: string;
}

class ContractOnlyAIProviderAdapter implements AIProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind: AIProviderKind;
  public readonly defaultModels: readonly string[];
  public readonly capabilities: AIProviderCapabilities;
  private readonly plannedPhase: string;
  private readonly statusSummary: string;

  constructor(descriptor: ContractProviderDescriptor) {
    this.id = descriptor.id;
    this.name = descriptor.name;
    this.kind = descriptor.kind;
    this.defaultModels = descriptor.defaultModels;
    this.capabilities = descriptor.capabilities;
    this.plannedPhase = descriptor.plannedPhase;
    this.statusSummary = descriptor.statusSummary;
  }

  public getStatus(): AIProviderStatus {
    return {
      providerId: this.id,
      availability: "contract-only",
      plannedPhase: this.plannedPhase,
      summary: this.statusSummary,
    };
  }

  public async testConnection(
    config: AIProviderConfig
  ): Promise<AIConnectionTestResult> {
    void config;
    return {
      ok: false,
      providerId: this.id,
      availability: "contract-only",
      message: `${this.name} is registered as a typed contract only. Connection testing arrives in ${this.plannedPhase}.`,
      checkedAt: new Date().toISOString(),
    };
  }

  public async generate(
    request: AICompletionRequest,
    config: AIProviderConfig
  ): Promise<AICompletionResponse> {
    void request;
    void config;
    throw new ProviderNotImplementedError(this.id, this.plannedPhase);
  }
}

export const BUILTIN_AI_PROVIDER_DESCRIPTORS: readonly ContractProviderDescriptor[] =
  [
    {
      id: "openai",
      name: "OpenAI",
      kind: "openai",
      defaultModels: ["gpt-4.1", "gpt-4.1-mini", "o4-mini"],
      plannedPhase: "Phase 2",
      statusSummary: "Contract registered · Live adapter planned for Phase 2",
      capabilities: {
        streaming: true,
        toolCalling: true,
        structuredOutput: true,
        vision: true,
        localExecution: false,
        requiresApiKey: true,
        maxContextTokens: 128_000,
        notes:
          "Requires a user-supplied OpenAI API key; subject to provider billing and rate limits.",
      },
    },
    {
      id: "anthropic",
      name: "Anthropic",
      kind: "anthropic",
      defaultModels: ["claude-sonnet-4-5", "claude-haiku-4-5"],
      plannedPhase: "Phase 2",
      statusSummary: "Contract registered · Live adapter planned for Phase 2",
      capabilities: {
        streaming: true,
        toolCalling: true,
        structuredOutput: true,
        vision: true,
        localExecution: false,
        requiresApiKey: true,
        maxContextTokens: 200_000,
        notes:
          "Requires a user-supplied Anthropic API key; subject to provider billing and rate limits.",
      },
    },
    {
      id: "google-gemini",
      name: "Google Gemini",
      kind: "google-gemini",
      defaultModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
      plannedPhase: "Phase 2",
      statusSummary: "Contract registered · Live adapter planned for Phase 2",
      capabilities: {
        streaming: true,
        toolCalling: true,
        structuredOutput: true,
        vision: true,
        localExecution: false,
        requiresApiKey: true,
        maxContextTokens: 1_000_000,
        notes:
          "Requires a user-supplied Google AI API key; subject to provider quotas and billing.",
      },
    },
    {
      id: "ollama-local",
      name: "Ollama / Local Inference",
      kind: "ollama-local",
      defaultModels: ["qwen2.5-coder:14b", "llama3.3:latest", "deepseek-coder-v2"],
      plannedPhase: "Phase 2",
      statusSummary: "Contract registered · Local server adapter planned for Phase 2",
      capabilities: {
        streaming: true,
        toolCalling: true,
        structuredOutput: true,
        vision: false,
        localExecution: true,
        requiresApiKey: false,
        notes:
          "Runs on user-managed hardware via Ollama or compatible local servers. Local inference still incurs hardware, memory, and energy costs.",
      },
    },
    {
      id: "generic-http",
      name: "Generic OpenAI-Compatible HTTP",
      kind: "generic-http",
      defaultModels: ["custom-model"],
      plannedPhase: "Phase 2",
      statusSummary: "Contract registered · Generic adapter planned for Phase 2",
      capabilities: {
        streaming: true,
        toolCalling: false,
        structuredOutput: false,
        vision: false,
        localExecution: false,
        requiresApiKey: true,
        notes:
          "Connects to self-hosted or third-party inference gateways implementing standard chat completion endpoints.",
      },
    },
  ];

export function createDefaultAIProviderRegistry(): AIProviderRegistry {
  const registry = new AIProviderRegistry();
  for (const descriptor of BUILTIN_AI_PROVIDER_DESCRIPTORS) {
    registry.register(new ContractOnlyAIProviderAdapter(descriptor));
  }
  return registry;
}
