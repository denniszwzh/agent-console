// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ThemeSwitch } from '../../src/web/components/ThemeSwitch.js';

afterEach(cleanup);

const radio = (name: string) => screen.getByRole('radio', { name });

describe('ThemeSwitch', () => {
  it('is a radio group named Theme with System, Light and Dark, in that order', () => {
    render(<ThemeSwitch theme="system" onChange={() => {}} />);
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy();
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual(['System', 'Light', 'Dark']);
  });

  it('checks the current theme only, and only that one is a tab stop', () => {
    render(<ThemeSwitch theme="light" onChange={() => {}} />);
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(screen.getAllByRole('radio').map((r) => (r as HTMLElement).tabIndex)).toEqual([-1, 0, -1]);
  });

  it('draws each choice as an icon with a tooltip, and no visible text', () => {
    render(<ThemeSwitch theme="system" onChange={() => {}} />);
    for (const [name, title] of [['System', 'System theme'], ['Light', 'Light theme'], ['Dark', 'Dark theme']] as const) {
      expect(radio(name).getAttribute('title')).toBe(title);
      expect(radio(name).textContent).toBe('');
      expect(radio(name).querySelector('svg.icon[aria-hidden="true"]')).not.toBeNull();
      expect(radio(name).getAttribute('type')).toBe('button');
    }
  });

  it('picks a theme on click, and does nothing for the one already picked', () => {
    const onChange = vi.fn();
    render(<ThemeSwitch theme="system" onChange={onChange} />);
    fireEvent.click(radio('Dark'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('dark');
    fireEvent.click(radio('System'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('moves with the arrow keys, picks at once, takes focus along and wraps at both ends', () => {
    const onChange = vi.fn();
    const { rerender } = render(<ThemeSwitch theme="system" onChange={onChange} />);
    radio('System').focus();
    fireEvent.keyDown(radio('System'), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('light');
    expect(document.activeElement).toBe(radio('Light'));
    rerender(<ThemeSwitch theme="light" onChange={onChange} />);
    fireEvent.keyDown(radio('Light'), { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith('dark');
    rerender(<ThemeSwitch theme="dark" onChange={onChange} />);
    fireEvent.keyDown(radio('Dark'), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('system');
    expect(document.activeElement).toBe(radio('System'));
    rerender(<ThemeSwitch theme="system" onChange={onChange} />);
    fireEvent.keyDown(radio('System'), { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('dark');
    rerender(<ThemeSwitch theme="dark" onChange={onChange} />);
    fireEvent.keyDown(radio('Dark'), { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith('light');
  });

  it('pin: keeps the page from scrolling on the four arrow keys', () => {
    render(<ThemeSwitch theme="light" onChange={() => {}} />);
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      radio('Light').focus();
      expect(fireEvent.keyDown(document.activeElement!, { key })).toBe(false);
    }
  });

  it('leaves arrow keys with Alt, Ctrl or Meta to the browser', () => {
    const onChange = vi.fn();
    render(<ThemeSwitch theme="system" onChange={onChange} />);
    for (const mod of ['altKey', 'ctrlKey', 'metaKey']) {
      expect(fireEvent.keyDown(radio('System'), { key: 'ArrowRight', [mod]: true })).toBe(true);
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not flip through the themes while an arrow key is held', () => {
    const onChange = vi.fn();
    render(<ThemeSwitch theme="system" onChange={onChange} />);
    radio('System').focus();
    expect(fireEvent.keyDown(radio('System'), { key: 'ArrowRight', repeat: true })).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(radio('System'));
  });

  it('leaves other keys alone, so Tab leaves the group and page shortcuts still work', () => {
    const onChange = vi.fn();
    render(<ThemeSwitch theme="system" onChange={onChange} />);
    for (const key of ['Tab', 'Home', 'a', '?']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      radio('System').dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(onChange).not.toHaveBeenCalled();
  });
});
