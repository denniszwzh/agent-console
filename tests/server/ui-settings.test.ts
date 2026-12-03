import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UI_SETTINGS } from '../../src/shared/ui-settings.js';
import { UiSettingsStore } from '../../src/server/ui-settings.js';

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
    expect(res).toEqual({ ok: true, settings: { revision: 1, projectOrder: [], recentDays: 3 } });
    expect(new UiSettingsStore(file).get()).toEqual({ revision: 1, projectOrder: [], recentDays: 3 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe(1);
  });

  it('keeps fields the patch leaves out', () => {
    const store = new UiSettingsStore(file);
    store.update({ revision: 0, projectOrder: ['a'] });
    store.update({ revision: 1, recentDays: 7 });
    expect(store.get()).toEqual({ revision: 2, projectOrder: ['a'], recentDays: 7 });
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
    expect(new UiSettingsStore(file).get()).toEqual({ revision: 4, projectOrder: [], recentDays: null });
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
  });
});
