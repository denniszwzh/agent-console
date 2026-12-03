import { describe, expect, it } from 'vitest';
import { isUiSettings, parseUiSettingsPatch } from '../../src/shared/ui-settings.js';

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
    expect(isUiSettings({ revision: 1, projectOrder: [], recentDays: null })).toBe(true);
    for (const v of [[], {}, { revision: 1, projectOrder: [] }, { revision: 1, projectOrder: [1], recentDays: null }]) expect(isUiSettings(v)).toBe(false);
  });
});
