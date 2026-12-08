import { describe, expect, it } from 'vitest';
import { DEFAULT_UI_SETTINGS, isUiSettings, isValidRecentDaysOptions, isValidTheme, isValidTourSeen, parseUiSettingsPatch, sortDayOptions } from '../../src/shared/ui-settings.js';

describe('parseUiSettingsPatch', () => {
  it('accepts a revision with either field and drops unknown fields', () => {
    expect(parseUiSettingsPatch({ revision: 2, recentDays: 3, extra: 1 })).toEqual({ ok: true, patch: { revision: 2, recentDays: 3 } });
    expect(parseUiSettingsPatch({ revision: 0, recentDays: null })).toEqual({ ok: true, patch: { revision: 0, recentDays: null } });
    expect(parseUiSettingsPatch({ revision: 1, projectOrder: ['a', 'b'] })).toEqual({ ok: true, patch: { revision: 1, projectOrder: ['a', 'b'] } });
  });
  it('rejects a patch with nothing to change', () => {
    expect(parseUiSettingsPatch({ revision: 0 }).ok).toBe(false);
  });
  it('rejects a bad revision', () => {
    for (const revision of [undefined, -1, 1.5, '1', 2 ** 53]) expect(parseUiSettingsPatch({ revision, recentDays: 3 }).ok).toBe(false);
    for (const body of [null, [], 'x']) expect(parseUiSettingsPatch(body).ok).toBe(false);
  });
  it('rejects bad recentDays', () => {
    for (const recentDays of [0, 366, 2.5, '3']) expect(parseUiSettingsPatch({ revision: 0, recentDays }).ok).toBe(false);
  });
  it('rejects bad projectOrder', () => {
    const bad = [['a', 'a'], [1], [''], ['x'.repeat(1025)], Array.from({ length: 1001 }, (_, i) => `k${i}`), 'a'];
    for (const projectOrder of bad) expect(parseUiSettingsPatch({ revision: 0, projectOrder }).ok).toBe(false);
  });
});
describe('isUiSettings', () => {
  it('checks every field', () => {
    const ok = { revision: 1, projectOrder: [], recentDays: null, recentDaysOptions: [1, 7], theme: 'system' };
    expect(isUiSettings(ok)).toBe(true);
    const bad = [
      [],
      {},
      { revision: 1, projectOrder: [] },
      { ...ok, projectOrder: [1] },
      { revision: 1, projectOrder: [], recentDays: null },
      { ...ok, recentDaysOptions: [] },
      { revision: 1, projectOrder: [], recentDays: null, recentDaysOptions: [1, 7] },
      { ...ok, theme: 'blue' },
    ];
    for (const v of bad) expect(isUiSettings(v)).toBe(false);
  });
});

describe('recent-days options', () => {
  it('accepts 1 to 10 distinct whole days from 1 to 365, in any order', () => {
    for (const v of [[30, 1], [365], [1], Array.from({ length: 10 }, (_, i) => i + 1)]) expect(isValidRecentDaysOptions(v)).toBe(true);
  });
  it('rejects anything else', () => {
    const bad = [[], Array.from({ length: 11 }, (_, i) => i + 1), [0], [366], [1.5], [3, 3], '1,3', [null], ['3'], null];
    for (const v of bad) expect(isValidRecentDaysOptions(v)).toBe(false);
  });
  it('sorts into a new array', () => {
    const input = [30, 2, 7];
    expect(sortDayOptions(input)).toEqual([2, 7, 30]);
    expect(input).toEqual([30, 2, 7]);
  });
  it('a patch may carry only the options, sorted', () => {
    expect(parseUiSettingsPatch({ revision: 1, recentDaysOptions: [7, 2] })).toEqual({ ok: true, patch: { revision: 1, recentDaysOptions: [2, 7] } });
  });
  it('rejects bad options in a patch', () => {
    expect(parseUiSettingsPatch({ revision: 1, recentDaysOptions: [] })).toEqual({ ok: false, error: 'recentDaysOptions is invalid' });
  });
});

describe('theme', () => {
  it('is the system theme by default', () => {
    expect(DEFAULT_UI_SETTINGS.theme).toBe('system');
  });
  it('accepts the three themes and nothing else', () => {
    for (const v of ['system', 'light', 'dark']) expect(isValidTheme(v)).toBe(true);
    for (const v of ['', 'Dark', 'auto', 'blue', 1, null, undefined, ['dark']]) expect(isValidTheme(v)).toBe(false);
  });
  it('a patch may carry only the theme', () => {
    expect(parseUiSettingsPatch({ revision: 1, theme: 'dark' })).toEqual({ ok: true, patch: { revision: 1, theme: 'dark' } });
  });
  it('rejects a theme it does not know in a patch', () => {
    for (const theme of ['blue', 'Dark', null, 1]) {
      expect(parseUiSettingsPatch({ revision: 1, theme })).toEqual({ ok: false, error: 'theme is invalid' });
    }
  });
  it('pin: treats an undefined theme in a patch as absent', () => {
    expect(parseUiSettingsPatch({ revision: 1, recentDays: 3, theme: undefined })).toEqual({ ok: true, patch: { revision: 1, recentDays: 3 } });
    expect(parseUiSettingsPatch({ revision: 1, theme: undefined }).ok).toBe(false);
  });
});

describe('tour progress', () => {
  const ok = { revision: 1, projectOrder: [], recentDays: null, recentDaysOptions: [1, 7], theme: 'system' };

  it('accepts settings without tour fields (a server that does not store them)', () => {
    expect(isUiSettings(ok)).toBe(true);
  });

  it('accepts valid tour fields', () => {
    expect(isUiSettings({ ...ok, tourSeen: ['basics', 'reading'], tourSkipped: true })).toBe(true);
  });

  it('rejects invalid tour fields', () => {
    const bad = [
      { ...ok, tourSeen: ['a', 'a'] },
      { ...ok, tourSeen: Array.from({ length: 21 }, (_, i) => `p${i}`) },
      { ...ok, tourSeen: [''] },
      { ...ok, tourSeen: ['x'.repeat(33)] },
      { ...ok, tourSeen: 'basics' },
      { ...ok, tourSkipped: 'yes' },
    ];
    for (const v of bad) expect(isUiSettings(v)).toBe(false);
  });

  it('isValidTourSeen accepts up to 20 ids of 1 to 32 characters', () => {
    expect(isValidTourSeen([])).toBe(true);
    expect(isValidTourSeen(Array.from({ length: 20 }, (_, i) => `p${i}`))).toBe(true);
    expect(isValidTourSeen(['x'.repeat(32)])).toBe(true);
    expect(isValidTourSeen([1])).toBe(false);
  });

  it('parses a patch carrying only tour fields', () => {
    expect(parseUiSettingsPatch({ revision: 1, tourSeen: ['basics'] })).toEqual({ ok: true, patch: { revision: 1, tourSeen: ['basics'] } });
    expect(parseUiSettingsPatch({ revision: 1, tourSkipped: true })).toEqual({ ok: true, patch: { revision: 1, tourSkipped: true } });
  });

  it('rejects a patch with invalid tour fields', () => {
    expect(parseUiSettingsPatch({ revision: 1, tourSeen: ['a', 'a'] }).ok).toBe(false);
    expect(parseUiSettingsPatch({ revision: 1, tourSkipped: 1 }).ok).toBe(false);
  });

  it('defaults to nothing seen and not skipped', () => {
    expect(DEFAULT_UI_SETTINGS).toMatchObject({ tourSeen: [], tourSkipped: false });
  });
});
