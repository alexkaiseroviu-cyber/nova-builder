import {
  type AICompletionRequest,
  type AICompletionResponse,
  type AIConnectionTestResult,
  type AIProviderAdapter,
  type AIProviderCapabilities,
  type AIProviderConfig,
  type AIProviderKind,
  type AIProviderStatus,
  NovaProviderError,
} from "./contracts";
import { AIProviderRegistry } from "./registry";

export interface BuiltinProviderDescriptor {
  id: string;
  name: string;
  kind: AIProviderKind;
  defaultModels: readonly string[];
  defaultBaseUrl?: string;
  credentialEnvVar?: string;
  capabilities: AIProviderCapabilities;
}

export const BUILTIN_AI_PROVIDER_DESCRIPTORS: readonly BuiltinProviderDescriptor[] =
  [
    {
      id: "openai",
      name: "OpenAI",
      kind: "openai",
      defaultModels: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o-mini", "o4-mini"],
      defaultBaseUrl: "https://api.openai.com/v1",
      credentialEnvVar: "OPENAI_API_KEY",
      capabilities: {
        streaming: true,
        toolCalling: true,
        structuredOutput: true,
        vision: true,
        localExecution: false,
        requiresApiKey: true,
        supportsCustomEndpoint: true,
        supportsModelDiscovery: true,
        maxContextTokens: 128_000,
        notes:
          "Requires OPENAI_API_KEY in the local Node gateway environment. Subject to OpenAI usage billing and rate limits.",
      },
    },
    {
      id: "anthropic",
      name: "Anthropic",
      kind: "anthropic",
      defaultModels: [
        "claude-sonnet-4-5",
        "claude-haiku-4-5",
        "claude-3-7-sonnet-latest",
      ],
      defaultBaseUrl: "https://api.anthropic.com",
      credentialEnvVar: "ANTHROPIC_API_KEY",
      capabilities: {
        streaming: true,
        toolCalling: true,
        structuredOutput: true,
        vision: true,
        localExecution: false,
        requiresApiKey: true,
        supportsCustomEndpoint: true,
        supportsModelDiscovery: false,
        maxContextTokens: 200_000,
        notes:
          "Requires ANTHROPIC_API_KEY in the local Node gateway environment. Subject to Anthropic usage billing and rate limits.",
      },
    },
    {
      id: "gemini",
      name: "Google Gemini",
      kind: "gemini",
      defaultModels: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
      defaultBaseUrl: "https://generativelanguage.googleapis.com",
      credentialEnvVar: "GEMINI_API_KEY",
      capabilities: {
        streaming: true,
        toolCalling: true,
        structuredOutput: true,
        vision: true,
        localExecution: false,
        requiresApiKey: true,
        supportsCustomEndpoint: true,
        supportsModelDiscovery: true,
        maxContextTokens: 1_000_000,
        notes:
          "Requires GEMINI_API_KEY in the local Node gateway environment. Key is sent via x-goog-api-key header, never in URLs.",
      },
    },
    {
      id: "ollama",
      name: "Ollama / Local Inference",
      kind: "ollama",
      defaultModels: ["qwen2.5-coder:7b", "llama3.2:latest", "deepseek-coder-v2"],
      defaultBaseUrl: "http://127.0.0.1:11434",
      capabilities: {
        streaming: true,
        toolCalling: true,
        structuredOutput: true,
        vision: false,
        localExecution: true,
        requiresApiKey: false,
        supportsCustomEndpoint: true,
        supportsModelDiscovery: true,
        notes:
          "Connects to a local Ollama-compatible server (optional). Local inference still incurs hardware, RAM/VRAM, and energy costs.",
      },
    },
    {
      id: "generic-http",
      name: "Generic HTTP Provider",
      kind: "generic-http",
      defaultModels: ["custom-model"],
      defaultBaseUrl: "",
      credentialEnvVar: "GENERIC_AI_API_KEY",
      capabilities: {
        streaming: true,
        toolCalling: false,
        structuredOutput: false,
        vision: false,
        localExecution: false,
        requiresApiKey: false,
        supportsCustomEndpoint: true,
        supportsModelDiscovery: false,
        notes:
          "Configurable HTTPS inference endpoint with SSRF protection, private-network blocking, custom request/response mapping, and optional env-based auth.",
      },
    },
  ];

class BrowserProxyDescriptorAdapter implements AIProviderAdapter {
  public readonly id: string;
  public readonly name: string;
  public readonly kind: AIProviderKind;
  public readonly defaultModels: readonly string[];
  public readonly defaultBaseUrl?: string;
  public readonly credentialEnvVar?: string;
  public readonly capabilities: AIProviderCapabilities;

  constructor(descriptor: BuiltinProviderDescriptor) {
    this.id = descriptor.id;
    this.name = descriptor.name;
    this.kind = descriptor.kind;
    this.defaultModels = descriptor.defaultModels;
    this.defaultBaseUrl = descriptor.defaultBaseUrl;
    this.credentialEnvVar = descriptor.credentialEnvVar;
    this.capabilities = descriptor.capabilities;
  }

  public getStatus(): AIProviderStatus {
    return {
      providerId: this.id,
      availability: "gateway-offline",
      credentialConfigured: false,
      credentialEnvVar: this.credentialEnvVar,
      summary: "Start the local AI gateway (npm run dev:gateway) to inspect live status",
    };
  }

  public async testConnection(
    config: AIProviderConfig
  ): Promise<AIConnectionTestResult> {
    void config;
    return {
      ok: false,
      providerId: this.id,
      availability: "gateway-offline",
      message: "Local AI gateway is not connected. Run npm run dev:gateway.",
      checkedAt: new Date().toISOString(),
    };
  }

  public async generate(
    request: AICompletionRequest
  ): Promise<AICompletionResponse> {
    void request;
    throw new NovaProviderError({
      category: "provider_unavailable",
      providerId: this.id,
      retryable: true,
      message:
        "AI generation requires the local Node gateway. Start it with npm run dev:gateway.",
    });
  }
}

export function createDefaultAIProviderRegistry(): AIProviderRegistry {
  const registry = new AIProviderRegistry();
  for (const descriptor of BUILTIN_AI_PROVIDER_DESCRIPTORS) {
    registry.register(new BrowserProxyDescriptorAdapter(descriptor));
  }
  return registry;
}
