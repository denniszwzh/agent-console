// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { SourceTabs, type TabSpec } from '../../src/web/components/SourceTabs.js';

const tabs: TabSpec[] = [
  { id: 'a', label: 'a.ts' },
  { id: 'b', label: 'b.ts' },
  { id: 'c', label: 'c.ts' },
];

function setMetrics(el: HTMLElement, m: { scrollWidth?: number; clientWidth?: number; scrollLeft?: number }) {
  for (const [key, value] of Object.entries(m)) Object.defineProperty(el, key, { value, configurable: true });
}

const list = (c: HTMLElement) => c.querySelector<HTMLElement>('.tab-list')!;

describe('SourceTabs overflow', () => {
  it('marks the edges that have content beyond them as the strip scrolls', () => {
    const { container } = render(<SourceTabs tabs={tabs} activeId="a" onSelect={() => {}} />);
    const el = list(container);
    expect(el.hasAttribute('data-overflow')).toBe(false);
    setMetrics(el, { scrollWidth: 300, clientWidth: 100, scrollLeft: 0 });
    fireEvent.scroll(el);
    expect(el.getAttribute('data-overflow')).toBe('end');
    setMetrics(el, { scrollLeft: 200 });
    fireEvent.scroll(el);
    expect(el.getAttribute('data-overflow')).toBe('start');
    setMetrics(el, { scrollWidth: 100, scrollLeft: 0 }); // a real element clamps scrollLeft once the content fits
    fireEvent.scroll(el);
    expect(el.hasAttribute('data-overflow')).toBe(false);
  });

  it('re-measures after a render even when nothing scrolled', () => {
    const { container, rerender } = render(<SourceTabs tabs={tabs} activeId="a" onSelect={() => {}} />);
    const el = list(container);
    setMetrics(el, { scrollWidth: 300, clientWidth: 100, scrollLeft: 0 });
    rerender(<SourceTabs tabs={[tabs[0]!, { ...tabs[1]!, answered: 2 }, tabs[2]!]} activeId="a" onSelect={() => {}} />);
    expect(el.getAttribute('data-overflow')).toBe('end');
  });

  it('re-measures once the web fonts have loaded', async () => {
    let resolveFonts!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveFonts = resolve;
    });
    const original = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', { value: { ready }, configurable: true });
    try {
      const { container } = render(<SourceTabs tabs={tabs} activeId="a" onSelect={() => {}} />);
      const el = list(container);
      expect(el.hasAttribute('data-overflow')).toBe(false);
      setMetrics(el, { scrollWidth: 300, clientWidth: 100, scrollLeft: 0 });
      await act(async () => {
        resolveFonts();
        await ready;
      });
      expect(el.getAttribute('data-overflow')).toBe('end');
    } finally {
      if (original) Object.defineProperty(document, 'fonts', original);
      else delete (document as unknown as Record<string, unknown>).fonts;
    }
  });
});

describe('SourceTabs wheel scrolling', () => {
  // A writable scrollLeft that clamps like a real element.
  function stubScroll(el: HTMLElement, scrollWidth: number, clientWidth: number, scrollLeft = 0) {
    let left = scrollLeft;
    Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true });
    Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true });
    Object.defineProperty(el, 'scrollLeft', {
      get: () => left,
      set: (v: number) => {
        left = Math.max(0, Math.min(v, scrollWidth - clientWidth));
      },
      configurable: true,
    });
  }
  const wheel = (el: HTMLElement, init: WheelEventInit) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(event);
    return event;
  };

  it('turns a vertical wheel into horizontal scrolling on an overflowing strip', () => {
    const { container } = render(<SourceTabs tabs={tabs} activeId="a" onSelect={() => {}} />);
    const el = list(container);
    stubScroll(el, 300, 100);
    const event = wheel(el, { deltaY: 40 });
    expect(el.scrollLeft).toBe(40);
    expect(event.defaultPrevented).toBe(true);
    fireEvent.scroll(el);
    expect(el.getAttribute('data-overflow')).toBe('both');
  });

  it('leaves a strip that does not overflow alone', () => {
    const { container } = render(<SourceTabs tabs={tabs} activeId="a" onSelect={() => {}} />);
    const el = list(container);
    // No clamping: without the overflow guard the hook would write scrollLeft and claim the event.
    let writes = 0;
    Object.defineProperty(el, 'scrollWidth', { value: 100, configurable: true });
    Object.defineProperty(el, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(el, 'scrollLeft', { get: () => writes * 40, set: () => void (writes += 1), configurable: true });
    const event = wheel(el, { deltaY: 40 });
    expect(writes).toBe(0);
    expect(event.defaultPrevented).toBe(false);
  });

  it('keeps the trailing control outside the scrolling strip', () => {
    const { container, getByRole } = render(<SourceTabs tabs={tabs} activeId="a" onSelect={() => {}} trailing={<button type="button">Add</button>} />);
    expect(list(container).contains(getByRole('button', { name: 'Add' }))).toBe(false);
  });

  it('lets the wheel fall through at the end of the strip', () => {
    const { container } = render(<SourceTabs tabs={tabs} activeId="a" onSelect={() => {}} />);
    const el = list(container);
    stubScroll(el, 300, 100, 200);
    const event = wheel(el, { deltaY: 40 });
    expect(el.scrollLeft).toBe(200);
    expect(event.defaultPrevented).toBe(false);
  });

  it('ignores a horizontal gesture', () => {
    const { container } = render(<SourceTabs tabs={tabs} activeId="a" onSelect={() => {}} />);
    const el = list(container);
    stubScroll(el, 300, 100);
    const event = wheel(el, { deltaX: 30, deltaY: 40 });
    expect(el.scrollLeft).toBe(0);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('SourceTabs close button', () => {
  it('pin: is an icon button, so it gets the icon-button sizes', () => {
    const { container } = render(<SourceTabs tabs={[{ id: 'a', label: 'a.ts', closable: true, closeLabel: 'Close a.ts' }]} activeId="a" onSelect={() => {}} onClose={() => {}} />);
    expect(container.querySelector('.tab-close')!.classList.contains('icon-btn')).toBe(true);
  });
});

describe('SourceTabs pinned tab and badges', () => {
  afterEach(cleanup);
  it('renders the pinned tab outside the scrolling list but in the same tablist', () => {
    const { container, getByRole } = render(<SourceTabs pinned={{ id: 's', label: 'Conversation' }} tabs={tabs} activeId="s" onSelect={() => {}} />);
    const pinned = getByRole('tab', { name: 'Conversation' });
    expect(pinned.classList.contains('tab-pinned')).toBe(true);
    expect(pinned.closest('.tab-list')).toBeNull();
    expect(pinned.closest('[role="tablist"]')).toBe(list(container).closest('[role="tablist"]'));
    expect(pinned.getAttribute('aria-selected')).toBe('true');
  });

  it('selects the pinned tab on click', () => {
    let selected = '';
    const { getByRole } = render(<SourceTabs pinned={{ id: 's', label: 'Conversation' }} tabs={tabs} activeId="a" onSelect={(id) => (selected = id)} />);
    fireEvent.click(getByRole('tab', { name: 'Conversation' }));
    expect(selected).toBe('s');
  });

  it('shows answered and answering badges', () => {
    const { getByRole, container } = render(
      <SourceTabs
        tabs={[
          { id: 'x', label: 'x.ts', answered: 3, answering: 1 },
          { id: 'y', label: 'y.ts', answered: 0, answering: 2 },
          { id: 'z', label: 'z.ts', answered: 2 },
        ]}
        activeId="x"
        onSelect={() => {}}
      />,
    );
    expect(getByRole('tab', { name: 'x.ts 3 answered, 1 being answered' })).toBeTruthy();
    expect(getByRole('tab', { name: 'y.ts 2 being answered' })).toBeTruthy();
    expect(getByRole('tab', { name: 'z.ts 2 answered' })).toBeTruthy();
    expect(container.querySelectorAll('.tab-count')).toHaveLength(2);
    expect(container.querySelectorAll('.tab-answering .responding-dot')).toHaveLength(2);
  });
});
