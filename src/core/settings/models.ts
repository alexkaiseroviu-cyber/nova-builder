import type { GenericHttpProviderConfig } from "../ai/contracts";

export interface AppSettings {
  defaultAIProviderId: string;
  defaultAIModel: string;
  providerEndpoints: Record<string, string>;
  localInferenceEndpoint: string;
  requestTimeoutMs: number;
  genericHttpConfig: GenericHttpProviderConfig;
  defaultDeploymentConnectorId: string;
  editorFontSize: number;
  updatedAt: string;
}

export const DEFAULT_GENERIC_HTTP_CONFIG: GenericHttpProviderConfig = {
  baseUrl: "",
  method: "POST",
  headers: {},
  authMode: "none",
  authHeaderName: "X-API-Key",
  credentialEnvVar: "GENERIC_AI_API_KEY",
  requestFormat: "openai_chat",
  customBodyTemplate: '{"model":"{{model}}","prompt":"{{prompt}}"}',
  responsePath: "choices.0.message.content",
  streamFormat: "none",
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  defaultAIProviderId: "openai",
  defaultAIModel: "gpt-4.1",
  providerEndpoints: {
    openai: "https://api.openai.com/v1",
    anthropic: "https://api.anthropic.com",
    gemini: "https://generativelanguage.googleapis.com",
    ollama: "http://127.0.0.1:11434",
  },
  localInferenceEndpoint: "http://127.0.0.1:11434",
  requestTimeoutMs: 30_000,
  genericHttpConfig: { ...DEFAULT_GENERIC_HTTP_CONFIG },
  defaultDeploymentConnectorId: "self-hosted-export",
  editorFontSize: 13,
  updatedAt: new Date(0).toISOString(),
};
