// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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
    rerender(<SourceTabs tabs={[tabs[0]!, { ...tabs[1]!, count: 2 }, tabs[2]!]} activeId="a" onSelect={() => {}} />);
    expect(el.getAttribute('data-overflow')).toBe('end');
  });
});
