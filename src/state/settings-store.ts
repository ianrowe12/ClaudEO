import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { log } from '../utils/logger.js';
import { DEFAULT_SETTINGS, type DashboardSettings, type SettingsLocks } from './settings-types.js';

const GLOBAL_DIR = join(homedir(), '.claudio');
const SETTINGS_FILE = 'settings.json';

export class SettingsStore {
  private settings: DashboardSettings;
  private locks: SettingsLocks;
  private listeners: Array<(settings: DashboardSettings) => void> = [];

  constructor(settings: DashboardSettings = { ...DEFAULT_SETTINGS }, locks: SettingsLocks = {}) {
    this.settings = settings;
    this.locks = locks;
  }

  getSettings(): DashboardSettings {
    return this.settings;
  }

  getLocks(): SettingsLocks {
    return this.locks;
  }

  /**
   * Merge partial updates. Locked fields are ignored (can't be changed from dashboard).
   */
  updateSettings(partial: Partial<DashboardSettings>): DashboardSettings {
    if (partial.budgetCap !== undefined && !this.locks.budgetCap) {
      this.settings.budgetCap = { ...this.settings.budgetCap, ...partial.budgetCap };
    }
    if (partial.autoApprovePlans !== undefined && !this.locks.autoApprovePlans) {
      this.settings.autoApprovePlans = partial.autoApprovePlans;
    }
    if (partial.autoContinuePauses !== undefined) {
      this.settings.autoContinuePauses = partial.autoContinuePauses;
    }
    if (partial.autoSelectRecommended !== undefined) {
      this.settings.autoSelectRecommended = partial.autoSelectRecommended;
    }
    if (partial.defaultPauseResponse !== undefined) {
      this.settings.defaultPauseResponse = partial.defaultPauseResponse;
    }
    this.notifyListeners();
    this.persistSync(); // Fire and forget
    return this.settings;
  }

  setLocks(locks: SettingsLocks): void {
    this.locks = locks;
  }

  onSettingsChange(listener: (settings: DashboardSettings) => void): void {
    this.listeners.push(listener);
  }

  private notifyListeners(): void {
    for (const l of this.listeners) {
      try {
        l(this.settings);
      } catch {
        // Listener errors are silently swallowed to avoid cascading failures
      }
    }
  }

  private persistSync(): void {
    this.persist().catch((err) => log.warn(`Failed to persist settings: ${err}`));
  }

  async persist(): Promise<void> {
    await mkdir(GLOBAL_DIR, { recursive: true });
    await writeFile(join(GLOBAL_DIR, SETTINGS_FILE), JSON.stringify(this.settings, null, 2), 'utf-8');
  }

  static async load(): Promise<SettingsStore> {
    try {
      const raw = await readFile(join(GLOBAL_DIR, SETTINGS_FILE), 'utf-8');
      const parsed = JSON.parse(raw) as Partial<DashboardSettings>;
      const merged: DashboardSettings = { ...DEFAULT_SETTINGS, ...parsed };
      if (parsed.budgetCap) {
        merged.budgetCap = { ...DEFAULT_SETTINGS.budgetCap, ...parsed.budgetCap };
      }
      return new SettingsStore(merged);
    } catch {
      return new SettingsStore();
    }
  }
}
