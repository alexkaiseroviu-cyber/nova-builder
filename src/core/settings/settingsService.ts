import type { SettingsStorageAdapter } from "../storage/storageAdapter";
import { type AppSettings, DEFAULT_APP_SETTINGS } from "./models";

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
      return { ...DEFAULT_APP_SETTINGS };
    }
    return {
      ...DEFAULT_APP_SETTINGS,
      ...saved,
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
    const next: AppSettings = {
      ...current,
      ...partial,
      editorFontSize: fontSize,
      updatedAt: new Date().toISOString(),
    };
    await this.storage.saveSettings(next);
    return next;
  }

  public async resetSettings(): Promise<AppSettings> {
    const reset: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      updatedAt: new Date().toISOString(),
    };
    await this.storage.saveSettings(reset);
    return reset;
  }
}
