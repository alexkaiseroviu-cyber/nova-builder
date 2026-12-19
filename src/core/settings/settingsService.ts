import type { SettingsStorageAdapter } from "../storage/storageAdapter";
import {
  type AppSettings,
  DEFAULT_APP_SETTINGS,
  DEFAULT_GENERIC_HTTP_CONFIG,
} from "./models";

function normalizeProviderId(id: string): string {
  if (id === "google-gemini") return "gemini";
  if (id === "ollama-local") return "ollama";
  return id;
}

export class SettingsService {
  private readonly storage: SettingsStorageAdapter;

  constructor(storage: SettingsStorageAdapter) {
    this.storage = storage;
  }

  public get backendInfo() {
    return this.storage.backendInfo;
  }

  public async loadSettings(): Promise<AppSettings> {
    const saved = await this.storage.loadSettings();
    if (!saved) {
      return structuredClone(DEFAULT_APP_SETTINGS);
    }
    return {
      ...DEFAULT_APP_SETTINGS,
      ...saved,
      defaultAIProviderId: normalizeProviderId(
        saved.defaultAIProviderId ?? DEFAULT_APP_SETTINGS.defaultAIProviderId
      ),
      providerEndpoints: {
        ...DEFAULT_APP_SETTINGS.providerEndpoints,
        ...(saved.providerEndpoints ?? {}),
      },
      genericHttpConfig: {
        ...DEFAULT_GENERIC_HTTP_CONFIG,
        ...(saved.genericHttpConfig ?? {}),
        headers: {
          ...(saved.genericHttpConfig?.headers ?? {}),
        },
      },
    };
  }

  public async saveSettings(
    partial: Partial<Omit<AppSettings, "updatedAt">>
  ): Promise<AppSettings> {
    const current = await this.loadSettings();
    const fontSize = Math.min(
      20,
      Math.max(11, Math.round(partial.editorFontSize ?? current.editorFontSize))
    );
    const timeoutMs = Math.min(
      180_000,
      Math.max(2_000, Math.round(partial.requestTimeoutMs ?? current.requestTimeoutMs))
    );

    const next: AppSettings = {
      ...current,
      ...partial,
      defaultAIProviderId: normalizeProviderId(
        partial.defaultAIProviderId ?? current.defaultAIProviderId
      ),
      providerEndpoints: {
        ...current.providerEndpoints,
        ...(partial.providerEndpoints ?? {}),
      },
      genericHttpConfig: {
        ...current.genericHttpConfig,
        ...(partial.genericHttpConfig ?? {}),
        headers: {
          ...(partial.genericHttpConfig?.headers ??
            current.genericHttpConfig.headers),
        },
      },
      editorFontSize: fontSize,
      requestTimeoutMs: timeoutMs,
      updatedAt: new Date().toISOString(),
    };
    await this.storage.saveSettings(next);
    return next;
  }

  public async resetSettings(): Promise<AppSettings> {
    const reset: AppSettings = {
      ...structuredClone(DEFAULT_APP_SETTINGS),
      updatedAt: new Date().toISOString(),
    };
    await this.storage.saveSettings(reset);
    return reset;
  }
}
