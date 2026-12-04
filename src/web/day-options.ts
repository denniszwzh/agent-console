import { MAX_RECENT_DAYS, MAX_RECENT_DAYS_OPTIONS, isValidRecentDays } from '../shared/ui-settings.js';

/** "1 day", "7 days". */
export const dayCount = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

const RANGE_ERROR = `Enter a whole number of days from 1 to ${MAX_RECENT_DAYS}.`;

/** Check a typed day count against the options already listed; the message says how to fix a bad entry. */
export function parseDayOption(input: string, options: readonly number[]): { ok: true; days: number } | { ok: false; error: string } {
  // NFKC turns full-width digits and spaces from CJK input methods into ASCII.
  const text = input.normalize('NFKC').trim();
  // Digits only: no sign, decimal point, exponent or hex prefix.
  if (!/^\d+$/.test(text)) return { ok: false, error: RANGE_ERROR };
  const days = Number(text);
  if (!isValidRecentDays(days)) return { ok: false, error: RANGE_ERROR };
  if (options.includes(days)) return { ok: false, error: `${dayCount(days)} is already in the list.` };
  if (options.length >= MAX_RECENT_DAYS_OPTIONS) {
    return { ok: false, error: `You can have up to ${MAX_RECENT_DAYS_OPTIONS} options. Remove one first.` };
  }
  return { ok: true, days };
}
