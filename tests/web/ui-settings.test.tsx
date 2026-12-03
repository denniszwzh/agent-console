// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { ApiError } from '../../src/web/api.js';
import { applyMove } from '../../src/web/project-order.js';
import { applyIntent, useUiSettings, type UiSettingsClient } from '../../src/web/ui-settings.js';
import { DEFAULT_UI_SETTINGS, type UiSettings, type UiSettingsPatch } from '../../src/shared/ui-settings.js';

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

function setup() {
  const fake = fakeClient();
  const onError = vi.fn();
  const hook = renderHook(() => useUiSettings(fake.client, onError), { wrapper });
  return { ...fake, onError, hook };
}

const settings = (revision: number, projectOrder: string[] = [], recentDays: number | null = null): UiSettings => ({
  revision,
  projectOrder,
  recentDays,
});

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

describe('useUiSettings', () => {
  it('reload loads settings', async () => {
    const s = setup();
    expect(s.hook.result.current.settings).toEqual(DEFAULT_UI_SETTINGS);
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
    expect(s.hook.result.current.settings).toEqual(DEFAULT_UI_SETTINGS);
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
      s.puts[0].reject(new ApiError('conflict', 409, undefined, { revision: 9, projectOrder: ['x', 'a', 'b'], recentDays: null })),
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
