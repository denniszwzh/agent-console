// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Anchor, ReviewUnit, SessionSummary, Thread } from '../../src/shared/types.js';
import { anchorOn, assistant, makeThread, makeUnit } from './fixtures.js';

const { ApiError } = await import('../../src/web/api.js');

const sessions: SessionSummary[] = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/work', lastActivity: '2026-11-16T05:00:00.000Z', title: 'one' }];
let unit: ReviewUnit;
let addThread: (unitId: string, anchor: Anchor, question: string, parentThreadId?: string) => Promise<Thread>;
let followUp: (threadId: string, text: string) => Promise<Thread>;
let stopThread: (threadId: string) => Promise<Thread>;

vi.mock('../../src/web/api.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/api.js')>()),
  api: {
    uiSettings: async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    saveUiSettings: async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    authMode: async () => ({ mode: 'token' }),
    sessions: async () => sessions,
    activity: async () => [],
    units: async () => [unit],
    addThread: (...args: Parameters<typeof addThread>) => addThread(...args),
    followUp: (...args: Parameters<typeof followUp>) => followUp(...args),
    stopThread: (...args: Parameters<typeof stopThread>) => stopThread(...args),
  },
  subscribeEvents: () => () => {},
}));

const { App } = await import('../../src/web/App.js');

/** A promise the test settles by hand, standing in for a slow server. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  unit = makeUnit({ id: 'u1', sessionId: 's1' });
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
});

async function askAbout(paragraph: string, question: string) {
  const block = (await screen.findByText(paragraph)).closest('.block') as HTMLElement;
  fireEvent.click(within(block).getByRole('button', { name: 'Ask about this paragraph' }));
  fireEvent.change(within(block).getByPlaceholderText('Ask about this passage…'), { target: { value: question } });
  await act(async () => {
    fireEvent.click(within(block).getByRole('button', { name: 'Send' }));
  });
  return block;
}

describe('App stops a thread', () => {
  it('Stop asks the server to stop the thread and shows it stopped', async () => {
    const running = makeThread('t1', anchorOn(unit), {
      unitId: 'u1',
      status: 'answering',
      messages: [{ id: 'q', role: 'user', content: 'Wrong question', createdAt: '' }],
    });
    unit = { ...unit, threads: [running] };
    const stopped = { ...running, status: 'stopped' as const };
    stopThread = vi.fn(async () => {
      unit = { ...unit, threads: [stopped] };
      return stopped;
    });
    render(<App />);
    // The App loads slowly when the whole suite runs at once.
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }, { timeout: 4000 }));
    expect(stopThread).toHaveBeenCalledWith('t1');
    expect(await screen.findByText('You stopped this answer.', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });
});

describe('App stops a thread whose follow-up is still being sent', () => {
  it('waits for the follow-up to reach the server before asking it to stop', async () => {
    const answered = makeThread('t1', anchorOn(unit), { unitId: 'u1', messages: [{ id: 'q', role: 'user', content: 'Q', createdAt: '' }, assistant('a1', 'A')] });
    unit = { ...unit, threads: [answered] };
    const slow = deferred<Thread>();
    const order: string[] = [];
    followUp = vi.fn(() => slow.promise);
    stopThread = vi.fn(async () => {
      order.push('stop');
      return { ...answered, status: 'stopped' as const };
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Follow up' }, { timeout: 4000 }));
    fireEvent.change(screen.getByPlaceholderText('Follow up in this thread…'), { target: { value: 'oops' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    expect(stopThread).not.toHaveBeenCalled();
    await act(async () => {
      order.push('followUp');
      slow.resolve({ ...answered, status: 'answering' });
    });
    await waitFor(() => expect(stopThread).toHaveBeenCalledWith('t1'));
    expect(order).toEqual(['followUp', 'stop']);
  });
});

describe('App shows questions before the server answers', () => {
  it('an asked question is shown answering at once, then replaced by the server thread', async () => {
    const slow = deferred<Thread>();
    addThread = vi.fn(() => slow.promise);
    render(<App />);
    const block = await askAbout('First paragraph.', 'Why first?');

    // The server has not answered yet.
    expect(within(block).queryByPlaceholderText('Ask about this passage…')).toBeNull();
    expect(within(block).getByText('Why first?', { selector: '.msg-user-text' })).toBeTruthy();
    expect(within(block).getByText('Answering…')).toBeTruthy();

    const real = makeThread('t-real', anchorOn(unit), {
      unitId: 'u1',
      status: 'answering',
      messages: [{ id: 'q', role: 'user', content: 'Why first?', createdAt: '' }],
    });
    unit = { ...unit, threads: [real] };
    await act(async () => {
      slow.resolve(real);
    });
    await waitFor(() => expect(document.querySelector('[data-thread-id="t-real"]')).not.toBeNull());
    expect(block.querySelectorAll('[data-thread-id]')).toHaveLength(1);
    expect(within(block).getAllByText('Why first?', { selector: '.msg-user-text' })).toHaveLength(1);
  });

  it('a question the server refuses is withdrawn and put back in the composer', async () => {
    const slow = deferred<Thread>();
    addThread = vi.fn(() => slow.promise);
    render(<App />);
    const block = await askAbout('First paragraph.', 'Why first?');
    expect(within(block).getByText('Answering…')).toBeTruthy();

    await act(async () => {
      slow.reject(new ApiError('parent thread is busy', 409));
    });
    expect(await screen.findByText(/parent thread is busy/)).toBeTruthy();
    expect(within(block).queryByText('Answering…')).toBeNull();
    const textarea = within(block).getByPlaceholderText('Ask about this passage…') as HTMLTextAreaElement;
    expect(textarea.value).toBe('Why first?');
  });

  it('a refused question is reported in a card that counts a second try and stays until dismissed', async () => {
    addThread = vi.fn(async () => {
      throw new ApiError('parent thread is busy', 409);
    });
    render(<App />);
    const block = await askAbout('First paragraph.', 'Why first?');
    const errors = () => [...document.querySelectorAll<HTMLElement>('.notification-error')];
    await waitFor(() => expect(errors()).toHaveLength(1));
    expect(screen.getByRole('alert').textContent).toContain('parent thread is busy');

    // The composer came back with the question: send it again.
    await act(async () => {
      fireEvent.click(within(block).getByRole('button', { name: 'Send' }));
    });
    await waitFor(() => expect(errors()[0]!.textContent).toContain('Action failed (2 times)'));
    expect(errors()).toHaveLength(1);

    fireEvent.click(within(errors()[0]!).getByRole('button', { name: 'Dismiss' }));
    expect(errors()).toHaveLength(0);
  });

  it('a follow-up is shown answering at once and comes back to the composer if it fails', async () => {
    const t = makeThread('t1', anchorOn(unit), {
      unitId: 'u1',
      messages: [{ id: 'q', role: 'user', content: 'Why first?', createdAt: '' }, assistant('a1', 'Because it is.')],
    });
    unit = { ...unit, threads: [t] };
    const slow = deferred<Thread>();
    followUp = vi.fn(() => slow.promise);
    render(<App />);
    const thread = (await screen.findByText('Because it is.')).closest('.thread') as HTMLElement;
    fireEvent.click(within(thread).getByRole('button', { name: 'Follow up' }));
    fireEvent.change(within(thread).getByPlaceholderText('Follow up in this thread…'), { target: { value: 'And second?' } });
    await act(async () => {
      fireEvent.click(within(thread).getByRole('button', { name: 'Send' }));
    });

    expect(within(thread).queryByPlaceholderText('Follow up in this thread…')).toBeNull();
    expect(within(thread).getByText('And second?')).toBeTruthy();
    expect(within(thread).getByText('Answering…')).toBeTruthy();

    await act(async () => {
      slow.reject(new ApiError('thread is busy', 409));
    });
    expect(within(thread).queryByText('Answering…')).toBeNull();
    const textarea = within(thread).getByPlaceholderText('Follow up in this thread…') as HTMLTextAreaElement;
    expect(textarea.value).toBe('And second?');
  });
});

describe('App keeps text typed while an earlier question was pending', () => {
  it('a failed question does not overwrite a new question being typed on the same block', async () => {
    const slow = deferred<Thread>();
    addThread = vi.fn(() => slow.promise);
    render(<App />);
    const block = await askAbout('First paragraph.', 'Why first?');
    fireEvent.click(within(block).getByRole('button', { name: '1 thread; ask another question' }));
    fireEvent.change(within(block).getByPlaceholderText('Ask about this passage…'), { target: { value: 'Something else' } });
    await act(async () => {
      slow.reject(new ApiError('boom', 500));
    });
    const textarea = within(block).getByPlaceholderText('Ask about this passage…') as HTMLTextAreaElement;
    expect(textarea.value).toBe('Something else');
  });
});
