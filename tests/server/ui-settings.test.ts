import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UI_SETTINGS } from '../../src/shared/ui-settings.js';
import { UiSettingsStore } from '../../src/server/ui-settings.js';

// Tour progress every stored settings object carries (none seen, not skipped) unless a test sets it.
const TOUR = { tourSeen: [], tourSkipped: false };

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(join(os.tmpdir(), 'ui-settings-'));
  file = join(dir, 'ui-settings.json');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('UiSettingsStore', () => {
  it('starts with defaults when the file is missing', () => {
    const store = new UiSettingsStore(file);
    expect(store.get()).toEqual(DEFAULT_UI_SETTINGS);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('applies a patch, bumps the revision and persists it', () => {
    const store = new UiSettingsStore(file);
    const res = store.update({ revision: 0, recentDays: 3 });
    expect(res).toEqual({ ok: true, settings: { revision: 1, projectOrder: [], recentDays: 3, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system', ...TOUR } });
    expect(new UiSettingsStore(file).get()).toEqual({ revision: 1, projectOrder: [], recentDays: 3, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system', ...TOUR });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe(1);
  });

  it('keeps fields the patch leaves out', () => {
    const store = new UiSettingsStore(file);
    store.update({ revision: 0, projectOrder: ['a'] });
    store.update({ revision: 1, recentDays: 7 });
    expect(store.get()).toEqual({ revision: 2, projectOrder: ['a'], recentDays: 7, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system', ...TOUR });
  });

  it('rejects a stale revision without writing', () => {
    const store = new UiSettingsStore(file);
    expect(store.update({ revision: 5, recentDays: 3 })).toEqual({ ok: false, current: DEFAULT_UI_SETTINGS });
    expect(fs.existsSync(file)).toBe(false);
  });

  it('falls back to defaults on a corrupt file', () => {
    fs.writeFileSync(file, '{not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(new UiSettingsStore(file).get()).toEqual(DEFAULT_UI_SETTINGS);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('falls back to defaults when the file cannot be read', () => {
    fs.mkdirSync(file);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let store!: UiSettingsStore;
    expect(() => { store = new UiSettingsStore(file); }).not.toThrow();
    expect(store.get()).toEqual(DEFAULT_UI_SETTINGS);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('drops invalid fields', () => {
    fs.writeFileSync(file, '{"version":1,"revision":4,"recentDays":"3","projectOrder":[1]}');
    expect(new UiSettingsStore(file).get()).toEqual({ revision: 4, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system', ...TOUR });
  });

  it('leaves state unchanged when the write fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const blocker = join(dir, 'blocker');
    const store = new UiSettingsStore(join(blocker, 'ui-settings.json'));
    // Created after loading, so only the write fails (loading from under a plain file would warn on POSIX).
    fs.writeFileSync(blocker, 'x');
    expect(() => store.update({ revision: 0, recentDays: 3 })).toThrow();
    expect(warn).not.toHaveBeenCalled();
    expect(fs.readdirSync(dir)).toEqual(['blocker']);
    expect(store.get()).toEqual(DEFAULT_UI_SETTINGS);
    expect(store.get().revision).toBe(0);
  });

  it('get returns a copy', () => {
    const store = new UiSettingsStore(file);
    store.get().projectOrder.push('x');
    expect(store.get().projectOrder).toEqual([]);
    expect(DEFAULT_UI_SETTINGS.projectOrder).toEqual([]);
    store.get().recentDaysOptions.push(99);
    expect(store.get().recentDaysOptions).toEqual([1, 3, 7, 14, 30]);
    expect(DEFAULT_UI_SETTINGS.recentDaysOptions).toEqual([1, 3, 7, 14, 30]);
  });

  it('gives an older file without day options the defaults and keeps the rest', () => {
    fs.writeFileSync(file, '{"version":1,"revision":4,"projectOrder":["a"],"recentDays":7}');
    expect(new UiSettingsStore(file).get()).toEqual({ revision: 4, projectOrder: ['a'], recentDays: 7, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system', ...TOUR });
  });

  it('gives a file with invalid day options the defaults and keeps the rest', () => {
    for (const bad of ['[]', '[0]', '[3,3]', '[366]', '[1.5]', '"7"', '[1,2,3,4,5,6,7,8,9,10,11]']) {
      fs.writeFileSync(file, `{"version":1,"revision":4,"projectOrder":["a"],"recentDays":7,"recentDaysOptions":${bad}}`);
      expect(new UiSettingsStore(file).get()).toEqual({ revision: 4, projectOrder: ['a'], recentDays: 7, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system', ...TOUR });
    }
  });

  it('sorts day options read from the file', () => {
    fs.writeFileSync(file, '{"version":1,"revision":1,"projectOrder":[],"recentDays":null,"recentDaysOptions":[30,2]}');
    expect(new UiSettingsStore(file).get().recentDaysOptions).toEqual([2, 30]);
  });

  it('saves day options sorted and leaves the other fields alone', () => {
    fs.writeFileSync(file, '{"version":1,"revision":4,"projectOrder":["a"],"recentDays":7}');
    const store = new UiSettingsStore(file);
    store.update({ revision: 4, recentDaysOptions: [9, 2] });
    expect(store.get()).toEqual({ revision: 5, projectOrder: ['a'], recentDays: 7, recentDaysOptions: [2, 9], theme: 'system', ...TOUR });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).recentDaysOptions).toEqual([2, 9]);
  });
});

describe('UiSettingsStore theme', () => {
  const old = { revision: 4, projectOrder: ['a'], recentDays: 7, recentDaysOptions: [2, 9] };

  it('saves the theme and keeps it when another field changes', () => {
    const store = new UiSettingsStore(file);
    expect(store.update({ revision: 0, theme: 'dark' })).toEqual({ ok: true, settings: { ...DEFAULT_UI_SETTINGS, revision: 1, theme: 'dark' } });
    store.update({ revision: 1, recentDays: 7 });
    expect(new UiSettingsStore(file).get()).toEqual({ ...DEFAULT_UI_SETTINGS, revision: 2, recentDays: 7, theme: 'dark' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).theme).toBe('dark');
  });

  it('reads a file written before themes existed as the system theme, keeping its other fields', () => {
    fs.writeFileSync(file, JSON.stringify({ version: 1, ...old }));
    expect(new UiSettingsStore(file).get()).toEqual({ ...old, theme: 'system', ...TOUR });
  });

  it.each(['"blue"', '"Dark"', 'null', '1', '["dark"]'])('falls back to the system theme for a stored theme of %s, keeping the rest', (bad) => {
    fs.writeFileSync(file, `{"version":1,"revision":4,"projectOrder":["a"],"recentDays":7,"recentDaysOptions":[2,9],"theme":${bad}}`);
    expect(new UiSettingsStore(file).get()).toEqual({ ...old, theme: 'system', ...TOUR });
  });
});

describe('UiSettingsStore tour progress', () => {
  it('starts with no part seen and not skipped', () => {
    expect(new UiSettingsStore(file).get()).toMatchObject({ tourSeen: [], tourSkipped: false });
  });

  it('saves tour progress and reads it back', () => {
    const store = new UiSettingsStore(file);
    const res = store.update({ revision: 0, tourSeen: ['basics'], tourSkipped: true });
    expect(res).toEqual({ ok: true, settings: { ...DEFAULT_UI_SETTINGS, revision: 1, tourSeen: ['basics'], tourSkipped: true } });
    expect(new UiSettingsStore(file).get()).toMatchObject({ revision: 1, tourSeen: ['basics'], tourSkipped: true });
  });

  it('keeps tour progress when another field changes', () => {
    const store = new UiSettingsStore(file);
    store.update({ revision: 0, tourSeen: ['basics', 'reading'] });
    store.update({ revision: 1, recentDays: 3 });
    expect(new UiSettingsStore(file).get()).toMatchObject({ recentDays: 3, tourSeen: ['basics', 'reading'], tourSkipped: false });
  });

  it('reads a file written before the tour existed as nothing seen, so upgraded users get the tour', () => {
    fs.writeFileSync(file, JSON.stringify({ version: 1, revision: 4, projectOrder: ['a'], recentDays: 7, recentDaysOptions: [2, 9], theme: 'dark' }));
    expect(new UiSettingsStore(file).get()).toEqual({ revision: 4, projectOrder: ['a'], recentDays: 7, recentDaysOptions: [2, 9], theme: 'dark', tourSeen: [], tourSkipped: false });
  });

  it('drops invalid stored tour progress', () => {
    fs.writeFileSync(file, JSON.stringify({ version: 1, revision: 4, projectOrder: [], recentDays: null, recentDaysOptions: [1], theme: 'system', tourSeen: ['a', 'a'], tourSkipped: 'yes' }));
    expect(new UiSettingsStore(file).get()).toMatchObject({ tourSeen: [], tourSkipped: false });
  });

  it('get returns a copy of tourSeen', () => {
    const store = new UiSettingsStore(file);
    store.get().tourSeen.push('x');
    expect(store.get().tourSeen).toEqual([]);
    expect(DEFAULT_UI_SETTINGS.tourSeen).toEqual([]);
  });
});
