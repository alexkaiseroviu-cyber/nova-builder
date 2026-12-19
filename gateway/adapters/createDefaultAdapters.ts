import { ServerProviderRegistry } from "../registry.js";
import { AnthropicAdapter } from "./anthropicAdapter.js";
import { GeminiAdapter } from "./geminiAdapter.js";
import { GenericHttpAdapter } from "./genericHttpAdapter.js";
import { OllamaAdapter } from "./ollamaAdapter.js";
import { OpenAIAdapter } from "./openaiAdapter.js";

export function createDefaultServerProviderRegistry(): ServerProviderRegistry {
  const registry = new ServerProviderRegistry();
  registry.register(new OpenAIAdapter());
  registry.register(new AnthropicAdapter());
  registry.register(new GeminiAdapter());
  registry.register(new OllamaAdapter());
  registry.register(new GenericHttpAdapter());
  return registry;
}
