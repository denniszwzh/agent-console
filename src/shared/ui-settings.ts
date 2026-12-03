/** Sidebar settings stored on the server and shared by every client. */
export interface UiSettings {
  /** Bumped on every successful write; a PUT must carry the revision it was based on. */
  revision: number;
  /** Project keys in the order the user arranged them; projects not listed sort first. */
  projectOrder: string[];
  /** Only show sessions changed within this many days; null shows all. */
  recentDays: number | null;
}

export interface UiSettingsPatch {
  revision: number;
  projectOrder?: string[];
  recentDays?: number | null;
}

export const DEFAULT_UI_SETTINGS: UiSettings = { revision: 0, projectOrder: [], recentDays: null };

export const RECENT_DAYS_OPTIONS = [1, 3, 7, 14, 30] as const;
export const MAX_RECENT_DAYS = 365;
export const MAX_PROJECT_ORDER = 1000;
export const MAX_PROJECT_KEY_LENGTH = 1024;

export function isValidRevision(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

export function isValidRecentDays(v: unknown): v is number | null {
  return v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_RECENT_DAYS);
}

export function isValidProjectOrder(v: unknown): v is string[] {
  if (!Array.isArray(v) || v.length > MAX_PROJECT_ORDER) return false;
  const seen = new Set<string>();
  for (const key of v) {
    if (typeof key !== 'string' || key.length < 1 || key.length > MAX_PROJECT_KEY_LENGTH || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isUiSettings(v: unknown): v is UiSettings {
  return isRecord(v) && isValidRevision(v.revision) && isValidProjectOrder(v.projectOrder) && isValidRecentDays(v.recentDays);
}

/** Validate a PUT body; unknown fields are dropped and at least one setting must be present. */
export function parseUiSettingsPatch(body: unknown): { ok: true; patch: UiSettingsPatch } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: 'Body must be an object' };
  if (!isValidRevision(body.revision)) return { ok: false, error: 'revision must be a non-negative integer' };
  const patch: UiSettingsPatch = { revision: body.revision };
  if ('projectOrder' in body && body.projectOrder !== undefined) {
    if (!isValidProjectOrder(body.projectOrder)) return { ok: false, error: 'projectOrder is invalid' };
    patch.projectOrder = body.projectOrder;
  }
  if ('recentDays' in body && body.recentDays !== undefined) {
    if (!isValidRecentDays(body.recentDays)) return { ok: false, error: 'recentDays is invalid' };
    patch.recentDays = body.recentDays;
  }
  if (patch.projectOrder === undefined && patch.recentDays === undefined) return { ok: false, error: 'Nothing to change' };
  return { ok: true, patch };
}
