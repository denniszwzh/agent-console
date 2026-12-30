// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { NodeMovedNotice } from '../../src/web/components/NodeMovedNotice.js';

afterEach(cleanup);

const TITLE = 'Node.js was moved or removed. Restart Agent Console.';
const PLAIN =
  'On the computer that runs Agent Console, stop it and start it again. Until then, new replies may not appear here, and you cannot ask Claude questions.';
const AT_LOGIN =
  'On the computer that runs Agent Console, run agent-console setup --autostart, then stop Agent Console and start it again. Until then, new replies may not appear here, and you cannot ask Claude questions.';

const region = () => document.querySelector('[role="status"]')!;
const title = () => region().querySelector('.callout-title')!.textContent;
const text = () => region().querySelector('.callout-body')!.textContent!.slice(TITLE.length);

describe('NodeMovedNotice', () => {
  it('says to restart Agent Console', () => {
    render(<NodeMovedNotice status={{ moved: true, startsAtLogin: false }} />);
    expect(title()).toBe(TITLE);
    expect(text()).toBe(PLAIN);
    expect(region().querySelector('code')).toBeNull();
    expect(region().querySelector('.callout-warn')).not.toBeNull();
  });

  it('adds the autostart step, with the command as code, when Agent Console starts at login', () => {
    render(<NodeMovedNotice status={{ moved: true, startsAtLogin: true }} />);
    expect(title()).toBe(TITLE);
    expect(text()).toBe(AT_LOGIN);
    expect([...region().querySelectorAll('code')].map((c) => c.textContent)).toEqual(['agent-console setup --autostart']);
  });

  it.each([null, { moved: false, startsAtLogin: false }])('keeps an empty status region for %j', (status) => {
    render(<NodeMovedNotice status={status} />);
    expect(region()).not.toBeNull();
    expect(region().childNodes).toHaveLength(0);
  });

  it('keeps the same region when the notice appears, so it is read out', () => {
    const { rerender } = render(<NodeMovedNotice status={null} />);
    const before = region();
    rerender(<NodeMovedNotice status={{ moved: true, startsAtLogin: false }} />);
    expect(region()).toBe(before);
  });

  it('does not read the icon out and adds nothing to focus or press', () => {
    render(<NodeMovedNotice status={{ moved: true, startsAtLogin: true }} />);
    expect(region().querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(region().querySelector('button, a, [tabindex]')).toBeNull();
  });
});
