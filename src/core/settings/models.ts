export interface AppSettings {
  defaultAIProviderId: string;
  defaultAIModel: string;
  localInferenceEndpoint: string;
  defaultDeploymentConnectorId: string;
  editorFontSize: number;
  updatedAt: string;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  defaultAIProviderId: "openai",
  defaultAIModel: "gpt-4.1",
  localInferenceEndpoint: "http://localhost:11434",
  defaultDeploymentConnectorId: "self-hosted-export",
  editorFontSize: 13,
  updatedAt: new Date(0).toISOString(),
};
