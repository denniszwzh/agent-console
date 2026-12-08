import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_UI_SETTINGS,
  isValidProjectOrder,
  isValidRecentDays,
  isValidRecentDaysOptions,
  isValidRevision,
  isValidTheme,
  isValidTourSeen,
  isValidTourSkipped,
  sortDayOptions,
  type StoredUiSettings,
  type UiSettingsPatch,
} from '../shared/ui-settings.js';
import { dataDir } from './paths.js';
import { writeFileAtomic } from './remote/fs-atomic.js';

function copy(s: StoredUiSettings): StoredUiSettings {
  return {
    revision: s.revision,
    projectOrder: [...s.projectOrder],
    recentDays: s.recentDays,
    recentDaysOptions: [...s.recentDaysOptions],
    theme: s.theme,
    tourSeen: [...s.tourSeen],
    tourSkipped: s.tourSkipped,
  };
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Sidebar settings kept in memory and persisted to <dataDir>/ui-settings.json. */
export class UiSettingsStore {
  private readonly file: string;
  private settings: StoredUiSettings;

  constructor(file?: string) {
    this.file = file ?? path.join(dataDir(), 'ui-settings.json');
    this.settings = this.load();
  }

  get(): StoredUiSettings {
    return copy(this.settings);
  }

  /** A stale revision changes nothing; a failed write throws and leaves memory as it was. */
  update(patch: UiSettingsPatch): { ok: true; settings: StoredUiSettings } | { ok: false; current: StoredUiSettings } {
    if (patch.revision !== this.settings.revision) return { ok: false, current: this.get() };
    const next: StoredUiSettings = {
      revision: this.settings.revision + 1,
      projectOrder: patch.projectOrder !== undefined ? [...patch.projectOrder] : [...this.settings.projectOrder],
      recentDays: patch.recentDays !== undefined ? patch.recentDays : this.settings.recentDays,
      recentDaysOptions:
        patch.recentDaysOptions !== undefined ? sortDayOptions(patch.recentDaysOptions) : [...this.settings.recentDaysOptions],
      theme: patch.theme !== undefined ? patch.theme : this.settings.theme,
      tourSeen: patch.tourSeen !== undefined ? [...patch.tourSeen] : [...this.settings.tourSeen],
      tourSkipped: patch.tourSkipped !== undefined ? patch.tourSkipped : this.settings.tourSkipped,
    };
    this.write(next);
    this.settings = next;
    return { ok: true, settings: copy(next) };
  }

  private load(): StoredUiSettings {
    let raw: string | null = null;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          raw = fs.readFileSync(this.file, 'utf8');
          break;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === 'ENOENT') return copy(DEFAULT_UI_SETTINGS);
          if ((code === 'EPERM' || code === 'EBUSY') && attempt < 5) {
            // Windows may briefly lock the file (AV, OneDrive); back off and retry.
            sleep(20 * (attempt + 1));
            continue;
          }
          throw e;
        }
      }
      const data: unknown = JSON.parse(raw);
      if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('not an object');
      const o = data as Record<string, unknown>;
      return {
        revision: isValidRevision(o.revision) ? o.revision : 0,
        projectOrder: isValidProjectOrder(o.projectOrder) ? [...o.projectOrder] : [],
        recentDays: isValidRecentDays(o.recentDays) ? o.recentDays : null,
        // Files written before day options existed get the defaults.
        recentDaysOptions: isValidRecentDaysOptions(o.recentDaysOptions)
          ? sortDayOptions(o.recentDaysOptions)
          : [...DEFAULT_UI_SETTINGS.recentDaysOptions],
        // Files written before themes existed, or holding a value this version does not know, follow the system.
        theme: isValidTheme(o.theme) ? o.theme : DEFAULT_UI_SETTINGS.theme,
        // Files written before the tour existed start with nothing seen, so upgraded users get the tour too.
        tourSeen: isValidTourSeen(o.tourSeen) ? [...o.tourSeen] : [],
        tourSkipped: isValidTourSkipped(o.tourSkipped) ? o.tourSkipped : false,
      };
    } catch (e) {
      console.warn(`[ui-settings] using defaults, cannot load ${this.file}: ${(e as Error).message}`);
      return copy(DEFAULT_UI_SETTINGS);
    }
  }

  private write(s: StoredUiSettings): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileAtomic(
      this.file,
      JSON.stringify({
        version: 1,
        revision: s.revision,
        projectOrder: s.projectOrder,
        recentDays: s.recentDays,
        recentDaysOptions: s.recentDaysOptions,
        theme: s.theme,
        tourSeen: s.tourSeen,
        tourSkipped: s.tourSkipped,
      }),
    );
  }
}
