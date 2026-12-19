import type {
  AICompletionRequest,
  AICompletionResponse,
  AIConnectionTestResult,
  AIProviderCapabilities,
  AIProviderCapabilityReport,
  AIProviderConfig,
  AIProviderKind,
  AIProviderStatus,
  NovaStreamEvent,
} from "../src/core/ai/contracts.js";
import type { DnsLookupFn } from "./ssrfGuard.js";

export interface GatewayRuntimeContext {
  env: Record<string, string | undefined>;
  fetchImpl: typeof fetch;
  dnsLookup?: DnsLookupFn;
  gatewayHost: string;
  gatewayPort: number;
}

export interface AIProviderServerAdapter {
  readonly id: string;
  readonly name: string;
  readonly kind: AIProviderKind;
  readonly defaultModels: readonly string[];
  readonly defaultBaseUrl?: string;
  readonly credentialEnvVar?: string;
  readonly capabilities: AIProviderCapabilities;
  getStatus(ctx: GatewayRuntimeContext): AIProviderStatus;
  testConnection(
    config: AIProviderConfig,
    ctx: GatewayRuntimeContext,
    signal?: AbortSignal
  ): Promise<AIConnectionTestResult>;
  generate(
    request: AICompletionRequest,
    ctx: GatewayRuntimeContext,
    signal?: AbortSignal
  ): Promise<AICompletionResponse>;
  stream(
    request: AICompletionRequest,
    ctx: GatewayRuntimeContext,
    onEvent: (event: NovaStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void>;
}

export class DuplicateServerProviderError extends Error {
  constructor(providerId: string) {
    super(`Gateway AI provider "${providerId}" is already registered.`);
    this.name = "DuplicateServerProviderError";
  }
}

export class ServerProviderRegistry {
  private readonly adapters = new Map<string, AIProviderServerAdapter>();

  public register(adapter: AIProviderServerAdapter): void {
    const id = adapter.id.trim();
    if (!id) {
      throw new Error("Server AI provider adapter id cannot be empty.");
    }
    if (this.adapters.has(id)) {
      throw new DuplicateServerProviderError(id);
    }
    this.adapters.set(id, adapter);
  }

  public unregister(providerId: string): boolean {
    return this.adapters.delete(providerId);
  }

  public has(providerId: string): boolean {
    return this.adapters.has(providerId);
  }

  public get(providerId: string): AIProviderServerAdapter | undefined {
    return this.adapters.get(providerId);
  }

  public list(): AIProviderServerAdapter[] {
    return Array.from(this.adapters.values());
  }

  public discoverCapabilities(
    ctx: GatewayRuntimeContext
  ): AIProviderCapabilityReport[] {
    return this.list().map((adapter) => ({
      id: adapter.id,
      name: adapter.name,
      kind: adapter.kind,
      defaultModels: adapter.defaultModels,
      defaultBaseUrl: adapter.defaultBaseUrl,
      credentialEnvVar: adapter.credentialEnvVar,
      capabilities: adapter.capabilities,
      status: adapter.getStatus(ctx),
    }));
  }
}
