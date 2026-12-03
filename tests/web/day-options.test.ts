import { describe, expect, it } from 'vitest';
import { parseDayOption } from '../../src/web/day-options.js';

const RANGE = 'Enter a whole number of days from 1 to 365.';
const TEN = Array.from({ length: 10 }, (_, i) => i + 1);

describe('parseDayOption', () => {
  it('reads whole days, ignoring spaces and leading zeros', () => {
    for (const [input, days] of [['7', 7], [' 7 ', 7], ['007', 7], ['365', 365], ['1', 1]] as const) {
      expect(parseDayOption(input, [30])).toEqual({ ok: true, days });
    }
  });

  it('rejects anything that is not a whole number from 1 to 365', () => {
    for (const input of ['', '   ', '7.5', '1e1', '-3', '0', '366', 'abc', '+7', '0x10']) {
      expect(parseDayOption(input, [30])).toEqual({ ok: false, error: RANGE });
    }
  });

  it('rejects a day already listed', () => {
    expect(parseDayOption('3', [3])).toEqual({ ok: false, error: '3 days is already in the list.' });
    expect(parseDayOption('1', [1])).toEqual({ ok: false, error: '1 day is already in the list.' });
  });

  it('rejects an eleventh option', () => {
    expect(parseDayOption('60', TEN)).toEqual({ ok: false, error: 'You can have up to 10 options. Remove one first.' });
  });

  it('accepts full-width digits typed with a CJK input method', () => {
    expect(parseDayOption('６０', [30])).toEqual({ ok: true, days: 60 });
    expect(parseDayOption('　７　', [30])).toEqual({ ok: true, days: 7 });
  });

  it('checks the format before the list', () => {
    expect(parseDayOption('abc', TEN)).toEqual({ ok: false, error: RANGE });
  });
});
