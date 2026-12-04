// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { Callout } from '../../src/web/components/Callout.js';
import { ICON_PATHS } from '../../src/web/components/Icon.js';

afterEach(cleanup);

describe('Callout', () => {
  it.each([['info', ICON_PATHS.info], ['warn', ICON_PATHS['alert-triangle']], ['danger', ICON_PATHS['alert-triangle']]] as const)('%s shows its icon, title and content', (tone, d) => {
    const { container } = render(<Callout tone={tone} title="Heads up">Body text</Callout>);
    const box = container.firstElementChild!;
    expect(box.className).toBe(`callout callout-${tone}`);
    expect(box.querySelector('.callout-icon path')!.getAttribute('d')).toBe(d);
    expect(box.querySelector('.callout-icon svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(box.querySelector('.callout-title')!.textContent).toBe('Heads up');
    expect(box.querySelector('.callout-body')!.textContent).toBe('Heads upBody text');
    expect(box.hasAttribute('role')).toBe(false);
  });

  it('takes a role, an extra class and its own icon, and needs no title', () => {
    const { container } = render(<Callout tone="info" role="status" className="banner-responding" icon={<i className="dot" />}>Working</Callout>);
    const box = container.firstElementChild!;
    expect(box.className).toBe('callout callout-info banner-responding');
    expect(box.getAttribute('role')).toBe('status');
    expect(box.querySelector('.callout-icon .dot')).not.toBeNull();
    expect(box.querySelector('svg')).toBeNull();
    expect(box.querySelector('.callout-title')).toBeNull();
  });
});
