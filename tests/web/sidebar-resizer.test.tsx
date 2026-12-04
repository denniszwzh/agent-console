// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { SidebarResizer } from '../../src/web/components/SidebarResizer.js';

/* jsdom has no layout: the window is 1024px wide (so half of it is 32rem at the 16px root font size) and the app starts at x = 0. */
function setup(width: number, overlay = false) {
  const target = document.createElement('div');
  target.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1024, bottom: 700, width: 1024, height: 700, x: 0, y: 0, toJSON: () => ({}) });
  document.body.appendChild(target);
  const targetRef = createRef<HTMLDivElement>() as { current: HTMLDivElement | null };
  targetRef.current = target;
  const onChange = vi.fn();
  const onReset = vi.fn();
  const view = render(<SidebarResizer targetRef={targetRef} width={width} overlay={overlay} onChange={onChange} onReset={onReset} />);
  return { target, handle: screen.getByRole('separator'), onChange, onReset, view };
}
const shown = (target: HTMLElement) => target.style.getPropertyValue('--sidebar-drag');

/** Frames asked for and not yet drawn; `drawFrame` runs them, the way the browser does before it paints. */
let frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
const drawFrame = () =>
  act(() => {
    const due = [...frames.values()];
    frames.clear();
    due.forEach((cb) => cb(0));
  });
/** A pointer move, and the frame that draws it. */
function moveTo(handle: HTMLElement, clientX: number, pointerId = 1) {
  fireEvent.pointerMove(handle, { pointerId, clientX });
  drawFrame();
}

beforeEach(() => {
  frames = new Map();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(++frameId, cb);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id);
  });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.className = '';
  vi.unstubAllGlobals();
});

describe('SidebarResizer', () => {
  it('is a focusable vertical separator that says the width and its limits', () => {
    const { handle } = setup(16.25);
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-label')).toBe('Sidebar width');
    expect(handle.getAttribute('tabindex')).toBe('0');
    expect(handle.getAttribute('aria-valuenow')).toBe('16.25');
    expect(handle.getAttribute('aria-valuemin')).toBe('14');
    expect(handle.getAttribute('aria-valuemax')).toBe('32');
    expect(handle.getAttribute('aria-valuetext')).toBe('16.25 rem');
    expect(handle.getAttribute('title')).toMatch(/Drag.*Double-click/);
  });

  it('names the sidebar as what it resizes', () => {
    const { handle } = setup(16.25);
    expect(handle.getAttribute('aria-controls')).toBe('sidebar');
  });

  it('passes the wheel on to the sidebar it lies over, which would not scroll under it otherwise', () => {
    const { target, handle } = setup(16.25);
    const sidebar = document.createElement('aside');
    sidebar.className = 'sidebar';
    sidebar.scrollBy = vi.fn() as unknown as typeof sidebar.scrollBy;
    target.appendChild(sidebar);
    fireEvent.wheel(handle, { deltaY: 120, deltaMode: 0 });
    expect(sidebar.scrollBy).toHaveBeenLastCalledWith({ top: 120 });
    // Line mode (Firefox with a mouse wheel): one and a half rem per line.
    fireEvent.wheel(handle, { deltaY: 3, deltaMode: 1 });
    expect(sidebar.scrollBy).toHaveBeenLastCalledWith({ top: 72 });
  });

  it('says the width on screen when a wider one is stored than this window shows', () => {
    const { handle } = setup(40);
    expect(handle.getAttribute('aria-valuenow')).toBe('32');
  });

  it('says the new limit and the new width on screen after the window is resized', () => {
    const { handle } = setup(40);
    act(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
      window.dispatchEvent(new Event('resize'));
    });
    expect(handle.getAttribute('aria-valuemax')).toBe('40');
    expect(handle.getAttribute('aria-valuenow')).toBe('40');
    act(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 920 });
      window.dispatchEvent(new Event('resize'));
    });
    // 920px: half the window is 28.75rem, but the content keeps 30rem of the 57.5rem.
    expect(handle.getAttribute('aria-valuemax')).toBe('27.5');
    expect(handle.getAttribute('aria-valuenow')).toBe('27.5');
  });

  it('lets the drawer be dragged and stepped up to 85% of the window', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
    const { target, handle, onChange } = setup(20, true);
    expect(handle.getAttribute('aria-valuemax')).toBe('31.875');
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 320 });
    moveTo(handle, 590);
    expect(shown(target)).toBe('31.875rem');
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(31.875);
    fireEvent.keyDown(handle, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith(31.875);
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith(21);
  });

  it('follows the pointer while dragging and saves the width on release', () => {
    const { target, handle, onChange } = setup(16.25);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 260 });
    expect(document.body.classList.contains('sidebar-resizing')).toBe(true);
    moveTo(handle, 320);
    expect(shown(target)).toBe('20rem');
    expect(handle.className).toContain('active');
    expect(handle.getAttribute('aria-valuenow')).toBe('20');
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(20);
    expect(shown(target)).toBe('');
    expect(document.body.classList.contains('sidebar-resizing')).toBe(false);
    expect(handle.className).not.toContain('active');
  });

  it('draws once per frame, and a release before the frame still saves where the pointer was', () => {
    const { target, handle, onChange } = setup(16.25);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 260 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 340 });
    expect(frames.size).toBe(1);
    expect(shown(target)).toBe('');
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(21.25);
    expect(frames.size).toBe(0);
    expect(shown(target)).toBe('');
  });

  it('keeps the grab point under the pointer: a press off the edge does not jump the width', () => {
    const { target, handle } = setup(16.25);
    // Pressed 3px right of the edge (the edge is at 260px), then moved 40px.
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 263 });
    moveTo(handle, 303);
    expect(shown(target)).toBe('18.75rem');
  });

  it('changes nothing for a press that does not move', () => {
    const { target, handle, onChange } = setup(16.25);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 260 });
    moveTo(handle, 261);
    expect(shown(target)).toBe('');
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.classList.contains('sidebar-resizing')).toBe(false);
  });

  it('stops at the minimum and at half the window', () => {
    const { target, handle, onChange } = setup(16.25);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 260 });
    moveTo(handle, 30);
    expect(shown(target)).toBe('14rem');
    moveTo(handle, 900);
    expect(shown(target)).toBe('32rem');
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(32);
  });

  it('keeps a width tuned on a bigger screen when dragged to this window limit', () => {
    const { handle, onChange } = setup(40);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 512 });
    moveTo(handle, 400);
    moveTo(handle, 800);
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('ignores other buttons and a second pointer', () => {
    const { target, handle, onChange } = setup(16.25);
    fireEvent.pointerDown(handle, { button: 2, pointerId: 1, pointerType: 'mouse', clientX: 260 });
    moveTo(handle, 400);
    expect(shown(target)).toBe('');
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 260 });
    moveTo(handle, 500, 2);
    expect(shown(target)).toBe('');
    fireEvent.pointerUp(handle, { pointerId: 2 });
    expect(document.body.classList.contains('sidebar-resizing')).toBe(true);
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('saves what was reached when the drag is cancelled', () => {
    const { target, handle, onChange } = setup(16.25);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 260 });
    moveTo(handle, 340);
    fireEvent.pointerCancel(handle, { pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(21.25);
    expect(shown(target)).toBe('');
  });

  it('resets on a double-click', () => {
    const { handle, onChange, onReset } = setup(25);
    fireEvent.doubleClick(handle);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('moves with the arrow keys, Home and End, and keeps those keys from scrolling the page', () => {
    const { handle, onChange } = setup(16.25);
    for (const [key, width] of [
      ['ArrowRight', 17.25],
      ['ArrowLeft', 15.25],
      ['Home', 14],
      ['End', 32],
    ] as const) {
      const e = createEvent.keyDown(handle, { key });
      fireEvent(handle, e);
      expect(onChange).toHaveBeenLastCalledWith(width);
      expect(e.defaultPrevented).toBe(true);
    }
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it('leaves other keys and modified arrows alone', () => {
    const { handle, onChange } = setup(16.25);
    const tab = createEvent.keyDown(handle, { key: 'Tab' });
    fireEvent(handle, tab);
    expect(tab.defaultPrevented).toBe(false);
    fireEvent.keyDown(handle, { key: 'ArrowRight', altKey: true });
    fireEvent.keyDown(handle, { key: 'ArrowRight', ctrlKey: true });
    fireEvent.keyDown(handle, { key: 'ArrowLeft', metaKey: true });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not leave the page unselectable when it goes away in the middle of a drag', () => {
    const { target, handle, view } = setup(16.25);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 260 });
    moveTo(handle, 320);
    view.unmount();
    expect(document.body.classList.contains('sidebar-resizing')).toBe(false);
    expect(shown(target)).toBe('');
  });
});
