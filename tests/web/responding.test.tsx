// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { RespondingBanner, formatElapsed } from '../../src/web/components/Responding.js';
import { Sidebar } from '../../src/web/components/Sidebar.js';
import type { SessionActivity } from '../../src/shared/types.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const T0 = Date.parse('2026-11-16T10:00:00.000Z');
const activity = (over: Partial<SessionActivity> = {}): SessionActivity => ({
  sessionId: 's1',
  agent: 'claude',
  cwd: 'C:\\proj',
  since: new Date(T0).toISOString(),
  lastChange: new Date(T0).toISOString(),
  prompt: 'explain the cache',
  ...over,
});

describe('formatElapsed', () => {
  it('formats m:ss and h:mm:ss and never goes negative', () => {
    const iso = new Date(T0).toISOString();
    expect(formatElapsed(iso, T0 + 5_000)).toBe('0:05');
    expect(formatElapsed(iso, T0 + 125_000)).toBe('2:05');
    expect(formatElapsed(iso, T0 + 3_725_000)).toBe('1:02:05');
    expect(formatElapsed(iso, T0 - 10_000)).toBe('0:00');
  });
});

describe('RespondingBanner', () => {
  it('shows the prompt and a ticking elapsed time', () => {
    vi.useFakeTimers({ now: T0 + 61_000 });
    render(<RespondingBanner activity={activity()} />);
    const banner = screen.getByRole('status');
    expect(banner.classList.contains('callout-info')).toBe(true);
    expect(banner.classList.contains('banner-responding')).toBe(true);
    expect(banner.querySelector('.callout-icon .responding-dot')).not.toBeNull();
    expect(banner.querySelector('svg')).toBeNull();
    expect(banner.textContent).toContain('Main session is responding');
    expect(banner.textContent).toContain('for 1:01');
    expect(banner.textContent).toContain('“explain the cache”');
    expect(banner.textContent).toContain('The new reply will appear here when it is done');
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(banner.textContent).toContain('for 1:03');
  });

  it('says when the session has gone quiet, and never mentions integrating', () => {
    vi.useFakeTimers({ now: T0 + 4 * 60_000 });
    render(<RespondingBanner activity={activity()} />);
    const text = screen.getByRole('status').textContent ?? '';
    expect(text).toContain('No activity for 4 min');
    expect(text).not.toContain('Integrate');
    expect(text).not.toContain('conclusion');
  });
});

describe('Sidebar responding badge', () => {
  it('marks only the responding sessions', () => {
    render(
      <Sidebar
        sessions={[
          { sessionId: 's1', agent: 'claude', cwd: 'C:\\a', lastActivity: new Date(T0).toISOString() },
          { sessionId: 's2', agent: 'codex', cwd: 'C:\\b', lastActivity: new Date(T0).toISOString() },
        ]}
        responding={new Set(['s1'])}
        unitsBySession={{}}
        selectedSession={null}
        selectedUnit={null}
        onSelect={() => {}}
      />,
    );
    const badges = screen.getAllByTitle('Main session is responding');
    expect(badges).toHaveLength(1);
    expect(badges[0].closest('li')?.querySelector('.session-project')?.textContent).toBe('a');
    expect(badges[0].closest('li')?.textContent).not.toContain('codex');
  });
});
