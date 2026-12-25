// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { FRAME_NAV_MESSAGE } from '../../src/shared/nav-message.js';
import { isMacPlatform, mouseNav, navKey, useNavInput } from '../../src/web/nav-input.js';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const key = (init: Partial<KeyboardEventInit> & { isComposing?: boolean }) => ({ key: '', code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, ...init });

describe('mouseNav', () => {
  it('maps the side buttons', () => {
    expect(mouseNav(3)).toBe('back');
    expect(mouseNav(4)).toBe('forward');
    for (const b of [0, 1, 2]) expect(mouseNav(b)).toBeNull();
  });
});

describe('navKey', () => {
  it('uses Alt+arrows off a Mac', () => {
    expect(navKey(key({ altKey: true, key: 'ArrowLeft', code: 'ArrowLeft' }), false)).toBe('back');
    expect(navKey(key({ altKey: true, key: 'ArrowRight', code: 'ArrowRight' }), false)).toBe('forward');
    expect(navKey(key({ metaKey: true, code: 'BracketLeft', key: '[' }), false)).toBeNull();
  });

  it('uses Cmd+brackets on a Mac and leaves Option+arrows to the text', () => {
    expect(navKey(key({ altKey: true, key: 'ArrowLeft' }), true)).toBeNull();
    expect(navKey(key({ metaKey: true, code: 'BracketLeft', key: '[' }), true)).toBe('back');
    expect(navKey(key({ metaKey: true, code: 'BracketRight', key: ']' }), true)).toBe('forward');
    expect(navKey(key({ metaKey: true, code: '', key: ']' }), true)).toBe('forward');
  });

  it('ignores other modifiers and input-method composition', () => {
    expect(navKey(key({ altKey: true, ctrlKey: true, key: 'ArrowLeft' }), false)).toBeNull();
    expect(navKey(key({ altKey: true, shiftKey: true, key: 'ArrowLeft' }), false)).toBeNull();
    expect(navKey(key({ altKey: true, key: 'ArrowLeft', isComposing: true }), false)).toBeNull();
    expect(navKey(key({ metaKey: true, shiftKey: true, code: 'BracketLeft' }), true)).toBeNull();
  });
});

describe('isMacPlatform', () => {
  it('reads userAgentData first', () => {
    expect(isMacPlatform({ platform: 'Win32', userAgentData: { platform: 'macOS' } })).toBe(true);
    expect(isMacPlatform({ platform: 'MacIntel' })).toBe(true);
    expect(isMacPlatform({ platform: 'Win32', userAgentData: { platform: 'Windows' } })).toBe(false);
  });
});

describe('useNavInput', () => {
  const mount = () => {
    const onNavigate = vi.fn();
    renderHook(() => useNavInput(onNavigate));
    return onNavigate;
  };
  const mouse = (type: string, button: number) => {
    const e = new MouseEvent(type, { button, cancelable: true, bubbles: true });
    window.dispatchEvent(e);
    return e;
  };
  const keyDown = (init: KeyboardEventInit) => {
    const e = new KeyboardEvent('keydown', { cancelable: true, bubbles: true, ...init });
    document.body.dispatchEvent(e);
    return e;
  };

  it('swallows side buttons and navigates on mouseup', () => {
    const onNavigate = mount();
    expect(mouse('mousedown', 3).defaultPrevented).toBe(true);
    expect(mouse('auxclick', 3).defaultPrevented).toBe(true);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(mouse('mouseup', 3).defaultPrevented).toBe(true);
    expect(onNavigate).toHaveBeenCalledWith('back');
    mouse('mouseup', 4);
    expect(onNavigate).toHaveBeenLastCalledWith('forward');
    expect(mouse('mouseup', 0).defaultPrevented).toBe(false);
    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  it('a held key is swallowed on every repeat but navigates once', () => {
    const onNavigate = mount();
    const events = [keyDown({ altKey: true, key: 'ArrowLeft', code: 'ArrowLeft' }), keyDown({ altKey: true, key: 'ArrowLeft', code: 'ArrowLeft', repeat: true }), keyDown({ altKey: true, key: 'ArrowLeft', code: 'ArrowLeft', repeat: true })];
    expect(events.every((e) => e.defaultPrevented)).toBe(true);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('swallows but does not navigate while a dialog makes the page inert', () => {
    const root = document.createElement('div');
    root.id = 'root';
    root.setAttribute('inert', '');
    document.body.append(root);
    const onNavigate = mount();
    expect(mouse('mouseup', 3).defaultPrevented).toBe(true);
    expect(keyDown({ altKey: true, key: 'ArrowRight', code: 'ArrowRight' }).defaultPrevented).toBe(true);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  describe('messages from a scripted svg frame', () => {
    const frame = (hovered: boolean) => {
      const f = document.createElement('iframe');
      f.setAttribute('src', '/svg-frame');
      document.body.append(f);
      const matches = f.matches.bind(f);
      f.matches = (sel: string) => (sel === ':hover' ? hovered : matches(sel));
      return f;
    };
    const post = (data: unknown, source: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: source as Window }));

    it('takes them from a frame under the pointer', () => {
      const f = frame(true);
      const onNavigate = mount();
      post({ type: FRAME_NAV_MESSAGE, direction: 'forward' }, f.contentWindow);
      expect(onNavigate).toHaveBeenCalledWith('forward');
    });

    it('ignores other windows, other shapes and frames neither hovered nor focused', () => {
      const hovered = frame(true);
      const idle = frame(false);
      const onNavigate = mount();
      post({ type: FRAME_NAV_MESSAGE, direction: 'back' }, window);
      post({ type: FRAME_NAV_MESSAGE, direction: 'sideways' }, hovered.contentWindow);
      post({ type: 'other', direction: 'back' }, hovered.contentWindow);
      post(FRAME_NAV_MESSAGE, hovered.contentWindow);
      post({ type: FRAME_NAV_MESSAGE, direction: 'back' }, idle.contentWindow);
      expect(onNavigate).not.toHaveBeenCalled();
    });
  });
});
