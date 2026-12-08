/** How the panel is coloured: follow the system, or always light or dark. */
export type Theme = 'system' | 'light' | 'dark';
export const THEMES: readonly Theme[] = Object.freeze(['system', 'light', 'dark'] as const);

export function isValidTheme(v: unknown): v is Theme {
  return typeof v === 'string' && (THEMES as readonly string[]).includes(v);
}

/** Sidebar settings stored on the server and shared by every client. */
export interface UiSettings {
  /** Bumped on every successful write; a PUT must carry the revision it was based on. */
  revision: number;
  /** Project keys in the order the user arranged them; projects not listed sort first. */
  projectOrder: string[];
  /** Only show sessions changed within this many days; null shows all. */
  recentDays: number | null;
  /** The day counts offered in the sidebar's day menu, ascending; "All time" is always offered on top of them. */
  recentDaysOptions: number[];
  /** Light, dark, or whatever the system uses. */
  theme: Theme;
  /** Tour parts already shown. Absent when the server does not store tour progress (an older server). */
  tourSeen?: string[];
  /** The user skipped the tour: no part starts on its own any more. Absent like `tourSeen`. */
  tourSkipped?: boolean;
}

/** The settings as the server stores them: tour progress is always there. */
export type StoredUiSettings = Required<UiSettings>;

export interface UiSettingsPatch {
  revision: number;
  projectOrder?: string[];
  recentDays?: number | null;
  recentDaysOptions?: number[];
  theme?: Theme;
  tourSeen?: string[];
  tourSkipped?: boolean;
}

export const DEFAULT_RECENT_DAYS_OPTIONS: readonly number[] = Object.freeze([1, 3, 7, 14, 30]);
export const MAX_RECENT_DAYS_OPTIONS = 10;

export const DEFAULT_UI_SETTINGS: StoredUiSettings = {
  revision: 0,
  projectOrder: [],
  recentDays: null,
  recentDaysOptions: [...DEFAULT_RECENT_DAYS_OPTIONS],
  theme: 'system',
  tourSeen: [],
  tourSkipped: false,
};

export const MAX_RECENT_DAYS = 365;
export const MAX_PROJECT_ORDER = 1000;
export const MAX_PROJECT_KEY_LENGTH = 1024;
export const MAX_TOUR_SEEN = 20;
export const MAX_TOUR_ID_LENGTH = 32;

export function isValidRevision(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

export function isValidRecentDays(v: unknown): v is number | null {
  return v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_RECENT_DAYS);
}

/** 1 to MAX_RECENT_DAYS_OPTIONS distinct whole day counts, each a valid `recentDays`; any order. */
export function isValidRecentDaysOptions(v: unknown): v is number[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_RECENT_DAYS_OPTIONS) return false;
  return v.every((d) => d !== null && isValidRecentDays(d)) && new Set(v).size === v.length;
}

/** Day options in ascending order, as a new array. */
export function sortDayOptions(options: readonly number[]): number[] {
  return [...options].sort((a, b) => a - b);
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

/** Up to MAX_TOUR_SEEN distinct part ids of 1 to MAX_TOUR_ID_LENGTH characters (ids of later versions are kept). */
export function isValidTourSeen(v: unknown): v is string[] {
  if (!Array.isArray(v) || v.length > MAX_TOUR_SEEN) return false;
  return v.every((id) => typeof id === 'string' && id.length >= 1 && id.length <= MAX_TOUR_ID_LENGTH) && new Set(v).size === v.length;
}

export function isValidTourSkipped(v: unknown): v is boolean {
  return typeof v === 'boolean';
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isUiSettings(v: unknown): v is UiSettings {
  return (
    isRecord(v) &&
    isValidRevision(v.revision) &&
    isValidProjectOrder(v.projectOrder) &&
    isValidRecentDays(v.recentDays) &&
    isValidRecentDaysOptions(v.recentDaysOptions) &&
    isValidTheme(v.theme) &&
    (v.tourSeen === undefined || isValidTourSeen(v.tourSeen)) &&
    (v.tourSkipped === undefined || isValidTourSkipped(v.tourSkipped))
  );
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
  if ('recentDaysOptions' in body && body.recentDaysOptions !== undefined) {
    if (!isValidRecentDaysOptions(body.recentDaysOptions)) return { ok: false, error: 'recentDaysOptions is invalid' };
    patch.recentDaysOptions = sortDayOptions(body.recentDaysOptions);
  }
  if ('theme' in body && body.theme !== undefined) {
    if (!isValidTheme(body.theme)) return { ok: false, error: 'theme is invalid' };
    patch.theme = body.theme;
  }
  if ('tourSeen' in body && body.tourSeen !== undefined) {
    if (!isValidTourSeen(body.tourSeen)) return { ok: false, error: 'tourSeen is invalid' };
    patch.tourSeen = body.tourSeen;
  }
  if ('tourSkipped' in body && body.tourSkipped !== undefined) {
    if (!isValidTourSkipped(body.tourSkipped)) return { ok: false, error: 'tourSkipped is invalid' };
    patch.tourSkipped = body.tourSkipped;
  }
  if (
    patch.projectOrder === undefined &&
    patch.recentDays === undefined &&
    patch.recentDaysOptions === undefined &&
    patch.theme === undefined &&
    patch.tourSeen === undefined &&
    patch.tourSkipped === undefined
  ) {
    return { ok: false, error: 'Nothing to change' };
  }
  return { ok: true, patch };
}
