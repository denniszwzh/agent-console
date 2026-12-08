// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { ApiError } from '../../src/web/api.js';
import { applyMove } from '../../src/web/project-order.js';
import { applyIntent, useUiSettings, type UiSettingsClient } from '../../src/web/ui-settings.js';
import { type Theme, type UiSettings, type UiSettingsPatch } from '../../src/shared/ui-settings.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

interface Deferred {
  resolve(v: unknown): void;
  reject(e: unknown): void;
}

// A client whose every GET / PUT returns a promise the test settles by hand.
function fakeClient() {
  const gets: Deferred[] = [];
  const puts: (Deferred & { patch: UiSettingsPatch })[] = [];
  const client: UiSettingsClient = {
    get: vi.fn(() => new Promise<unknown>((resolve, reject) => gets.push({ resolve, reject }))),
    put: vi.fn((patch: UiSettingsPatch) => new Promise<unknown>((resolve, reject) => puts.push({ patch, resolve, reject }))),
  };
  return { client, gets, puts };
}

const wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;

function setup(initialTheme?: Theme) {
  const fake = fakeClient();
  const onError = vi.fn();
  const hook = renderHook(() => useUiSettings(fake.client, onError, initialTheme), { wrapper });
  return { ...fake, onError, hook };
}

const settings = (revision: number, projectOrder: string[] = [], recentDays: number | null = null): UiSettings => ({
  revision,
  projectOrder,
  recentDays,
  recentDaysOptions: [1, 3, 7, 14, 30],
  theme: 'system',
});

/** The error the client throws for a 409 whose body is the server's current settings. */
const conflict = (s: UiSettings) => new ApiError('409 Conflict', 409, undefined, { ...s });

/** Start with confirmed settings by answering a reload. */
async function seed(s: ReturnType<typeof setup>, value: UiSettings) {
  await act(async () => {
    const done = s.hook.result.current.reload();
    s.gets[s.gets.length - 1].resolve(value);
    await done;
  });
}

describe('applyIntent', () => {
  it('sets recentDays and keeps the revision', () => {
    expect(applyIntent(settings(3, ['a'], null), { kind: 'recentDays', days: 7 })).toEqual(settings(3, ['a'], 7));
  });

  it('applies a move to the project order', () => {
    const move = { key: 'b', target: 'a', place: 'before' as const };
    const base = settings(2, ['a', 'b'], 3);
    expect(applyIntent(base, { kind: 'move', move, presentKeys: ['c', 'a', 'b'] })).toEqual({
      ...base,
      projectOrder: applyMove(['a', 'b'], ['c', 'a', 'b'], move),
    });
  });
});

describe('applyIntent for day options', () => {
  const withOptions = (recentDaysOptions: number[]) => ({ ...settings(2), recentDaysOptions });
  const TEN = Array.from({ length: 10 }, (_, i) => i + 1);

  it('adds a day in order', () => {
    expect(applyIntent(withOptions([1, 30]), { kind: 'dayOptions', op: 'add', days: 7 }).recentDaysOptions).toEqual([1, 7, 30]);
  });
  it('does not add a day twice or past the limit', () => {
    expect(applyIntent(withOptions([1, 7]), { kind: 'dayOptions', op: 'add', days: 7 }).recentDaysOptions).toEqual([1, 7]);
    expect(applyIntent(withOptions(TEN), { kind: 'dayOptions', op: 'add', days: 60 }).recentDaysOptions).toEqual(TEN);
  });
  it('removes a day but never the last one', () => {
    expect(applyIntent(withOptions([1, 7]), { kind: 'dayOptions', op: 'remove', days: 1 }).recentDaysOptions).toEqual([7]);
    expect(applyIntent(withOptions([7]), { kind: 'dayOptions', op: 'remove', days: 7 }).recentDaysOptions).toEqual([7]);
  });
  it('resets to the defaults', () => {
    expect(applyIntent(withOptions([2]), { kind: 'dayOptions', op: 'reset' }).recentDaysOptions).toEqual([1, 3, 7, 14, 30]);
  });
});

describe('useUiSettings', () => {
  it('saves an added day option', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'dayOptions', op: 'add', days: 2 }));
    expect(s.hook.result.current.settings.recentDaysOptions).toEqual([1, 2, 3, 7, 14, 30]);
    expect(s.puts[0].patch).toEqual({ revision: 3, recentDaysOptions: [1, 2, 3, 7, 14, 30] });
  });

  it('replays an added day on top of options another tab changed', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'dayOptions', op: 'add', days: 2 }));
    await act(async () => s.puts[0].reject(conflict({ ...settings(9), recentDaysOptions: [1, 60] })));
    expect(s.puts).toHaveLength(2);
    expect(s.puts[1].patch).toEqual({ revision: 9, recentDaysOptions: [1, 2, 60] });
  });

  it('skips the save when the replayed change no longer changes anything', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'dayOptions', op: 'add', days: 60 }));
    const full = { ...settings(9), recentDaysOptions: Array.from({ length: 10 }, (_, i) => i + 1) };
    await act(async () => s.puts[0].reject(conflict(full)));
    expect(s.puts).toHaveLength(1);
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.hook.result.current.settings).toEqual(full);
    // The queue moved on: the next change is sent.
    act(() => s.hook.result.current.change({ kind: 'recentDays', days: 7 }));
    expect(s.puts).toHaveLength(2);
  });

  it('reload loads settings', async () => {
    const s = setup();
    expect(s.hook.result.current.settings).toEqual(settings(0));
    await seed(s, settings(2, ['a'], 7));
    expect(s.hook.result.current.settings).toEqual(settings(2, ['a'], 7));
  });

  it('reload without force keeps a newer confirmed revision; with force it replaces', async () => {
    const s = setup();
    await seed(s, settings(5, ['a'], 7));
    await seed(s, settings(1, ['b'], null));
    expect(s.hook.result.current.settings).toEqual(settings(5, ['a'], 7));
    await act(async () => {
      const done = s.hook.result.current.reload(true);
      s.gets[s.gets.length - 1].resolve(settings(0));
      await done;
    });
    expect(s.hook.result.current.settings).toEqual(settings(0));
  });

  it('ignores a malformed GET answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup();
    await seed(s, [] as unknown as UiSettings);
    expect(s.hook.result.current.settings).toEqual(settings(0));
    expect(s.onError).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('applies a change at once and confirms it with the server answer', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'recentDays', days: 3 }));
    expect(s.hook.result.current.settings.recentDays).toBe(3);
    expect(s.puts).toHaveLength(1);
    expect(s.puts[0].patch).toEqual({ revision: 3, recentDays: 3 });
    await act(async () => s.puts[0].resolve(settings(4, [], 3)));
    expect(s.hook.result.current.settings).toEqual(settings(4, [], 3));
  });

  it('keeps a queued move shown while an earlier one is saved', async () => {
    const s = setup();
    await seed(s, settings(3, ['a', 'b', 'c']));
    const present = ['a', 'b', 'c'];
    const first = { key: 'c', target: 'a', place: 'before' as const };
    const second = { key: 'b', target: 'a', place: 'before' as const };
    act(() => {
      s.hook.result.current.change({ kind: 'move', move: first, presentKeys: present });
      s.hook.result.current.change({ kind: 'move', move: second, presentKeys: present });
    });
    expect(s.puts).toHaveLength(1);
    expect(s.puts[0].patch).toEqual({ revision: 3, projectOrder: ['c', 'a', 'b'] });
    expect(s.hook.result.current.settings.projectOrder).toEqual(['c', 'b', 'a']);

    await act(async () => s.puts[0].resolve(settings(4, ['c', 'a', 'b'])));
    expect(s.puts).toHaveLength(2);
    expect(s.puts[1].patch).toEqual({ revision: 4, projectOrder: ['c', 'b', 'a'] });
    expect(s.hook.result.current.settings.projectOrder).toEqual(['c', 'b', 'a']);

    await act(async () => s.puts[1].resolve(settings(5, ['c', 'b', 'a'])));
    expect(s.hook.result.current.settings).toEqual(settings(5, ['c', 'b', 'a']));
  });

  it('ignores events that are not newer than the confirmed revision', async () => {
    const s = setup();
    await seed(s, settings(4, ['a'], 7));
    act(() => s.hook.result.current.receive(settings(4, ['b'], null)));
    act(() => s.hook.result.current.receive(settings(3, ['c'], 1)));
    expect(s.hook.result.current.settings).toEqual(settings(4, ['a'], 7));
    act(() => s.hook.result.current.receive(settings(6, ['d'], 14)));
    expect(s.hook.result.current.settings).toEqual(settings(6, ['d'], 14));
  });

  it('keeps a newer event over a late PUT response', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'recentDays', days: 7 }));
    expect(s.puts[0].patch).toEqual({ revision: 3, recentDays: 7 });
    act(() => s.hook.result.current.receive(settings(4, [], 7)));
    act(() => s.hook.result.current.receive(settings(5, ['z'], 30)));
    await act(async () => s.puts[0].resolve(settings(4, [], 7)));
    expect(s.hook.result.current.settings).toEqual(settings(5, ['z'], 30));
  });

  it("retries a move once on 409 against the server's settings", async () => {
    const s = setup();
    await seed(s, settings(3, ['a', 'b']));
    const intent = { kind: 'move' as const, move: { key: 'b', target: 'a', place: 'before' as const }, presentKeys: ['a', 'b'] };
    act(() => s.hook.result.current.change(intent));
    expect(s.puts[0].patch).toEqual({ revision: 3, projectOrder: ['b', 'a'] });
    await act(async () =>
      s.puts[0].reject(new ApiError('conflict', 409, undefined, { revision: 9, projectOrder: ['x', 'a', 'b'], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' })),
    );
    expect(s.puts).toHaveLength(2);
    expect(s.puts[1].patch).toEqual({ revision: 9, projectOrder: applyMove(['x', 'a', 'b'], ['a', 'b'], intent.move) });
    await act(async () => s.puts[1].resolve(settings(10, ['x', 'b', 'a'])));
    expect(s.hook.result.current.settings).toEqual(settings(10, ['x', 'b', 'a']));
    expect(s.onError).not.toHaveBeenCalled();
  });

  it('clears the whole queue on failure, reports once and reloads', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => {
      s.hook.result.current.change({ kind: 'recentDays', days: 7 });
      s.hook.result.current.change({ kind: 'recentDays', days: 14 });
    });
    expect(s.hook.result.current.settings.recentDays).toBe(14);
    const getsBefore = s.gets.length;
    const failure = new ApiError('Not signed in', 401);
    await act(async () => s.puts[0].reject(failure));
    expect(s.hook.result.current.settings).toEqual(settings(3));
    expect(s.onError).toHaveBeenCalledTimes(1);
    expect(s.onError).toHaveBeenCalledWith(failure);
    expect(s.puts).toHaveLength(1);
    expect(s.gets).toHaveLength(getsBefore + 1);
    await act(async () => s.gets[s.gets.length - 1].resolve(settings(2, ['q'], 1)));
    expect(s.hook.result.current.settings).toEqual(settings(2, ['q'], 1));
    expect(s.puts).toHaveLength(1);
  });

  it('reports a failed reload through onError without rejecting', async () => {
    const s = setup();
    await seed(s, settings(3, ['a'], 7));
    const failure = new ApiError('Not signed in', 401);
    let outcome = 'pending';
    await act(async () => {
      const done = s.hook.result.current.reload();
      s.gets[s.gets.length - 1].reject(failure);
      await done.then(
        () => (outcome = 'resolved'),
        () => (outcome = 'rejected'),
      );
    });
    expect(outcome).toBe('resolved');
    expect(s.onError).toHaveBeenCalledTimes(1);
    expect(s.onError).toHaveBeenCalledWith(failure);
    expect(s.hook.result.current.settings).toEqual(settings(3, ['a'], 7));
  });

  const moveB = {
    kind: 'move' as const,
    move: { key: 'b', target: 'a', place: 'before' as const },
    presentKeys: ['a', 'b'],
  };

  // Every intent is idempotent now, so these tests show the holding through a second change (someone else's
  // recentDays) that must not appear before the in-flight PUT settles.
  it('holds back an event that arrives while a PUT is in flight', async () => {
    const s = setup();
    await seed(s, settings(3, ['a', 'b']));
    act(() => s.hook.result.current.change(moveB));
    expect(s.hook.result.current.settings.projectOrder).toEqual(['b', 'a']);
    act(() => s.hook.result.current.receive(settings(5, ['b', 'a'], 7)));
    expect(s.hook.result.current.settings).toEqual(settings(3, ['b', 'a']));
    await act(async () => s.puts[0].resolve(settings(4, ['b', 'a'])));
    expect(s.hook.result.current.settings).toEqual(settings(5, ['b', 'a'], 7));
  });

  it("holds back an event that arrives before a replay's answer", async () => {
    const s = setup();
    await seed(s, settings(3, ['a', 'b']));
    act(() => s.hook.result.current.change(moveB));
    await act(async () => s.puts[0].reject(conflict(settings(9, ['x', 'a', 'b']))));
    expect(s.puts[1].patch).toEqual({ revision: 9, projectOrder: ['x', 'b', 'a'] });
    expect(s.hook.result.current.settings.projectOrder).toEqual(['x', 'b', 'a']);
    act(() => s.hook.result.current.receive(settings(11, ['x', 'b', 'a'], 7)));
    expect(s.hook.result.current.settings.recentDays).toBeNull();
    await act(async () => s.puts[1].resolve(settings(10, ['x', 'b', 'a'])));
    expect(s.hook.result.current.settings).toEqual(settings(11, ['x', 'b', 'a'], 7));
    expect(s.onError).not.toHaveBeenCalled();
  });

  it('applies a forced reload that lands during an in-flight PUT only after the PUT settles', async () => {
    const s = setup();
    await seed(s, settings(3, ['a', 'b']));
    act(() => s.hook.result.current.change(moveB));
    await act(async () => {
      const done = s.hook.result.current.reload(true);
      // Read after the write and after someone else's change: it already contains the move.
      s.gets[s.gets.length - 1].resolve(settings(5, ['b', 'a'], 7));
      await done;
    });
    expect(s.hook.result.current.settings).toEqual(settings(3, ['b', 'a']));
    await act(async () => s.puts[0].resolve(settings(4, ['b', 'a'])));
    expect(s.hook.result.current.settings).toEqual(settings(5, ['b', 'a'], 7));
  });

  it('does not let a forced reload read before an in-flight PUT undo that PUT', async () => {
    const s = setup();
    await seed(s, settings(3, ['a', 'b']));
    act(() => s.hook.result.current.change(moveB));
    await act(async () => {
      const done = s.hook.result.current.reload(true);
      s.gets[s.gets.length - 1].resolve(settings(3, ['a', 'b']));
      await done;
    });
    await act(async () => s.puts[0].resolve(settings(4, ['b', 'a'])));
    expect(s.hook.result.current.settings).toEqual(settings(4, ['b', 'a']));
  });

  it('takes a 409 answer with a lower revision (the server restarted its revisions)', async () => {
    const s = setup();
    await seed(s, settings(7, ['a', 'b']));
    act(() => s.hook.result.current.change({ kind: 'recentDays', days: 3 }));
    await act(async () => s.puts[0].reject(conflict(settings(0))));
    expect(s.puts[1].patch).toEqual({ revision: 0, recentDays: 3 });
    expect(s.hook.result.current.settings).toEqual(settings(0, [], 3));
    await act(async () => s.puts[1].resolve(settings(1, [], 3)));
    expect(s.hook.result.current.settings).toEqual(settings(1, [], 3));
  });

  it('reports a plain message when the replay after a 409 conflicts again, and reloads', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'recentDays', days: 7 }));
    await act(async () => s.puts[0].reject(conflict(settings(5))));
    const getsBefore = s.gets.length;
    await act(async () => s.puts[1].reject(conflict(settings(6, ['z']))));
    expect(s.onError).toHaveBeenCalledTimes(1);
    expect((s.onError.mock.calls[0][0] as Error).message).toBe('Settings changed elsewhere; reloaded.');
    expect(s.gets).toHaveLength(getsBefore + 1);
    await act(async () => s.gets[s.gets.length - 1].resolve(settings(6, ['z'])));
    expect(s.hook.result.current.settings).toEqual(settings(6, ['z']));
  });

  it('reports once when the recovery reload after a failed PUT also fails', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'recentDays', days: 7 }));
    await act(async () => s.puts[0].reject(new Error('network down')));
    await act(async () => s.gets[s.gets.length - 1].reject(new Error('still down')));
    expect(s.onError).toHaveBeenCalledTimes(1);
    expect(s.hook.result.current.settings).toEqual(settings(3));
  });
});

describe('theme', () => {
  it('applyIntent sets the theme and keeps the rest', () => {
    const base = settings(3, ['a'], 7);
    expect(applyIntent(base, { kind: 'theme', theme: 'dark' })).toEqual({ ...base, theme: 'dark' });
  });

  it('shows the picked theme at once and saves only the theme', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'theme', theme: 'dark' }));
    expect(s.hook.result.current.settings.theme).toBe('dark');
    expect(s.puts[0].patch).toEqual({ revision: 3, theme: 'dark' });
    await act(async () => s.puts[0].resolve({ ...settings(4), theme: 'dark' }));
    expect(s.hook.result.current.settings).toEqual({ ...settings(4), theme: 'dark' });
  });

  it('does not save the theme that is already set', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'theme', theme: 'system' }));
    expect(s.puts).toHaveLength(0);
  });

  it('starts from the theme the page was painted with, until the server answers', async () => {
    const s = setup('dark');
    expect(s.hook.result.current.settings.theme).toBe('dark');
    expect(s.hook.result.current.settings.revision).toBe(0);
    await act(async () => {
      const done = s.hook.result.current.reload(true);
      s.gets[s.gets.length - 1].resolve({ ...settings(0), theme: 'light' });
      await done;
    });
    expect(s.hook.result.current.settings.theme).toBe('light');
  });

  it('replays a picked theme on top of settings another tab changed, without undoing them', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'theme', theme: 'dark' }));
    await act(async () => s.puts[0].reject(conflict(settings(9, ['x'], 7))));
    expect(s.puts).toHaveLength(2);
    expect(s.puts[1].patch).toEqual({ revision: 9, theme: 'dark' });
    expect(s.hook.result.current.settings).toEqual({ ...settings(9, ['x'], 7), theme: 'dark' });
  });

  it('goes back to the saved theme and reports it when the save fails', async () => {
    const s = setup();
    await seed(s, settings(3));
    act(() => s.hook.result.current.change({ kind: 'theme', theme: 'dark' }));
    await act(async () => s.puts[0].reject(new Error('offline')));
    expect(s.hook.result.current.settings.theme).toBe('system');
    expect(s.onError).toHaveBeenCalledTimes(1);
  });
});

describe('tour progress', () => {
  const tour = (seen: string[], skipped = false): UiSettings => ({ ...settings(3), tourSeen: seen, tourSkipped: skipped });

  it('applyIntent adds seen parts to settings without tour fields', () => {
    expect(applyIntent(settings(3), { kind: 'tour', seen: ['basics'], skipped: false })).toEqual(tour(['basics']));
  });

  it('applyIntent keeps the parts already seen and appends new ones once', () => {
    expect(applyIntent(tour(['basics']), { kind: 'tour', seen: ['basics', 'reading'], skipped: false }).tourSeen).toEqual(['basics', 'reading']);
  });

  it('applyIntent never takes a skip back', () => {
    const skipped = applyIntent(tour([]), { kind: 'tour', seen: [], skipped: true });
    expect(skipped.tourSkipped).toBe(true);
    expect(applyIntent(skipped, { kind: 'tour', seen: ['reading'], skipped: false }).tourSkipped).toBe(true);
  });

  it('has no tour fields until the server answers', () => {
    const s = setup();
    expect(s.hook.result.current.settings.tourSeen).toBeUndefined();
    expect(s.hook.result.current.settings.tourSkipped).toBeUndefined();
  });

  it('saves only the tour fields', async () => {
    const s = setup();
    await seed(s, tour([]));
    act(() => s.hook.result.current.change({ kind: 'tour', seen: ['basics'], skipped: false }));
    expect(s.hook.result.current.settings.tourSeen).toEqual(['basics']);
    expect(s.puts[0].patch).toEqual({ revision: 3, tourSeen: ['basics'], tourSkipped: false });
  });

  it('does not save tour progress that is already stored', async () => {
    const s = setup();
    await seed(s, tour(['basics']));
    act(() => s.hook.result.current.change({ kind: 'tour', seen: ['basics'], skipped: false }));
    expect(s.puts).toHaveLength(0);
  });

  it('merges seen parts with what another tab saved on a conflict', async () => {
    const s = setup();
    await seed(s, tour([]));
    act(() => s.hook.result.current.change({ kind: 'tour', seen: ['basics'], skipped: false }));
    await act(async () => s.puts[0].reject(conflict({ ...tour(['reading']), revision: 4 })));
    expect(s.puts[1].patch).toEqual({ revision: 4, tourSeen: ['reading', 'basics'], tourSkipped: false });
  });
});
