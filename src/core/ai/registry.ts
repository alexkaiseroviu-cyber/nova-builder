import type {
  AIProviderAdapter,
  AIProviderCapabilityReport,
  AIProviderConfig,
} from "./contracts";

export class DuplicateProviderError extends Error {
  constructor(providerId: string) {
    super(`AI provider "${providerId}" is already registered.`);
    this.name = "DuplicateProviderError";
  }
}

export class AIProviderRegistry {
  private readonly adapters = new Map<string, AIProviderAdapter>();

  public register(adapter: AIProviderAdapter): void {
    const id = adapter.id.trim();
    if (!id) {
      throw new Error("AI provider adapter id cannot be empty.");
    }
    if (this.adapters.has(id)) {
      throw new DuplicateProviderError(id);
    }
    this.adapters.set(id, adapter);
  }

  public unregister(providerId: string): boolean {
    return this.adapters.delete(providerId);
  }

  public has(providerId: string): boolean {
    return this.adapters.has(providerId);
  }

  public get(providerId: string): AIProviderAdapter | undefined {
    return this.adapters.get(providerId);
  }

  public list(): AIProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  public discoverCapabilities(
    configsByProvider?: Record<string, Partial<AIProviderConfig>>
  ): AIProviderCapabilityReport[] {
    return this.list().map((adapter) => ({
      id: adapter.id,
      name: adapter.name,
      kind: adapter.kind,
      defaultModels: adapter.defaultModels,
      defaultBaseUrl: adapter.defaultBaseUrl,
      credentialEnvVar: adapter.credentialEnvVar,
      capabilities: adapter.capabilities,
      status: adapter.getStatus(configsByProvider?.[adapter.id]),
    }));
  }
}
