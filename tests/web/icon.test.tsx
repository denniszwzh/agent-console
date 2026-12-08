// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Icon, ICON_PATHS } from '../../src/web/components/Icon.js';
import { AddFileButton, SourceTabs } from '../../src/web/components/SourceTabs.js';
import { UnitProvider } from '../../src/web/unit-context.js';
import { fakeActions, makeUnit } from './fixtures.js';

describe('Icon', () => {
  it('renders a decorative stroked svg at 16px by default', () => {
    const svg = render(<Icon name="x" />).container.querySelector('svg')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('width')).toBe('16');
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.querySelector('path')!.getAttribute('d')).toBe(ICON_PATHS.x);
  });
  it('takes a size', () => {
    expect(render(<Icon name="plus" size={20} />).container.querySelector('svg')!.getAttribute('height')).toBe('20');
  });
  it('has a path for every name', () => {
    for (const d of Object.values(ICON_PATHS)) expect(d).toMatch(/^M/);
    expect(Object.keys(ICON_PATHS)).toHaveLength(29);
  });
  it('has the icons the sidebar needs: settings, pin, the clock of the day menu, fold and unfold', () => {
    for (const name of ['settings', 'pin', 'clock', 'fold', 'unfold']) expect(Object.keys(ICON_PATHS)).toContain(name);
  });
  it('has the compass of the Tour button', () => {
    expect(Object.keys(ICON_PATHS)).toContain('compass');
  });
});

describe('icons in controls', () => {
  it('the tab close button is an icon button that keeps its name', () => {
    render(<SourceTabs tabs={[{ id: 'a', label: 'a.ts', closable: true }]} activeId="a" onSelect={() => {}} onClose={() => {}} />);
    const close = screen.getByRole('button', { name: 'Close a.ts' });
    expect(close.classList.contains('icon-btn')).toBe(true);
    expect(close.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
  it('the Add file button is an icon button that keeps its name', () => {
    render(
      <UnitProvider unit={makeUnit()} actions={fakeActions()}>
        <AddFileButton onAdding={() => {}} />
      </UnitProvider>,
    );
    const add = screen.getByRole('button', { name: 'Add file' });
    expect(add.classList.contains('icon-btn')).toBe(true);
    expect(add.textContent).toBe('');
    expect(add.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
});

describe('text glyphs are not used as icons', () => {
  const dir = path.resolve(process.cwd(), 'src/web');
  const files = [path.join(dir, 'App.tsx'), ...fs.readdirSync(path.join(dir, 'components')).filter((f) => f.endsWith('.tsx')).map((f) => path.join(dir, 'components', f))];
  it.each(files)('%s', (file) => {
    expect(fs.readFileSync(file, 'utf8')).not.toMatch(/[▾▸«☰×↓−⤓✕⛶]|\{'<\/>'\}/);
  });
});
