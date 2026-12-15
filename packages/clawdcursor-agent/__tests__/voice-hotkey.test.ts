import { describe, it, expect } from 'vitest';
import { HotkeyTracker, defaultHotkey, describeHotkey, parseHotkey, type KeyEvent } from '../src/voice/hotkey';

const KEYS = { Space: 57, Escape: 1, F9: 67, A: 30, Ctrl: 29, CtrlRight: 3613, Alt: 56, AltRight: 3640, Shift: 42, ShiftRight: 54, Meta: 3675, MetaRight: 3676 };
const ev = (keycode: number, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}): KeyEvent =>
  ({ keycode, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

describe('--hotkey parser', () => {
  it('reads modifiers and one key, in any case, with the platform names', () => {
    expect(parseHotkey('Ctrl+Alt+Space')).toEqual({ mods: ['ctrl', 'alt'], key: 'Space' });
    expect(parseHotkey('control + option + space')).toEqual({ mods: ['ctrl', 'alt'], key: 'Space' });
    expect(parseHotkey('cmd+shift+f9')).toEqual({ mods: ['meta', 'shift'], key: 'F9' });
    expect(parseHotkey('Ctrl+Win+a')).toEqual({ mods: ['ctrl', 'meta'], key: 'A' });
    expect(parseHotkey('ctrl+ctrl+Space').mods).toEqual(['ctrl']);
  });
  it('refuses a bare key (it would be typed into the focused window)', () => {
    expect(() => parseHotkey('Space')).toThrow(/no modifier/);
    expect(() => parseHotkey('F9')).toThrow(/no modifier/);
  });
  it('refuses a hotkey with no key, two keys, an unknown key, an empty one, and Escape', () => {
    expect(() => parseHotkey('Ctrl+Alt')).toThrow(/no main key/);
    expect(() => parseHotkey('Ctrl+A+B')).toThrow(/two main keys/);
    expect(() => parseHotkey('Ctrl+Banana')).toThrow(/Unknown key/);
    expect(() => parseHotkey('')).toThrow(/empty/);
    expect(() => parseHotkey('Ctrl+Escape')).toThrow(/Escape/);
  });
  it('defaults to Ctrl+Alt+Space, and Ctrl+Option+Space on macOS (both parse)', () => {
    expect(defaultHotkey('win32')).toBe('Ctrl+Alt+Space');
    expect(defaultHotkey('linux')).toBe('Ctrl+Alt+Space');
    expect(defaultHotkey('darwin')).toBe('Ctrl+Option+Space');
    for (const p of ['win32', 'linux', 'darwin']) expect(parseHotkey(defaultHotkey(p)).key).toBe('Space');
  });
  it('is shown the way the platform names its keys', () => {
    expect(describeHotkey(parseHotkey('Ctrl+Alt+Space'), 'win32')).toBe('Ctrl+Alt+Space');
    expect(describeHotkey(parseHotkey('Ctrl+Alt+Space'), 'darwin')).toBe('Ctrl+Option+Space');
    expect(describeHotkey(parseHotkey('meta+shift+F9'), 'win32')).toBe('Shift+Win+F9');
  });
});

describe('hotkey tracker (global key events)', () => {
  const make = () => new HotkeyTracker(parseHotkey('Ctrl+Alt+Space'), KEYS);

  it('is down when the key goes down with the modifiers held, and up when it is released', () => {
    const t = make();
    expect(t.keydown(ev(KEYS.Space, { ctrlKey: true, altKey: true }))).toBe('down');
    expect(t.isHeld).toBe(true);
    expect(t.keyup(ev(KEYS.Space, { ctrlKey: true, altKey: true }))).toBe('up');
    expect(t.isHeld).toBe(false);
  });
  it('ignores the key without every modifier, and other keys', () => {
    const t = make();
    expect(t.keydown(ev(KEYS.Space))).toBeNull();
    expect(t.keydown(ev(KEYS.Space, { ctrlKey: true }))).toBeNull();
    expect(t.keydown(ev(KEYS.A, { ctrlKey: true, altKey: true }))).toBeNull();
    expect(t.keyup(ev(KEYS.Space))).toBeNull();
  });
  it('ignores auto-repeat while held', () => {
    const t = make();
    t.keydown(ev(KEYS.Space, { ctrlKey: true, altKey: true }));
    expect(t.keydown(ev(KEYS.Space, { ctrlKey: true, altKey: true }))).toBeNull();
  });
  it('ends when a required modifier (either side) is released first', () => {
    const t = make();
    t.keydown(ev(KEYS.Space, { ctrlKey: true, altKey: true }));
    expect(t.keyup(ev(KEYS.Shift))).toBeNull();
    expect(t.keyup(ev(KEYS.AltRight))).toBe('up');
    expect(t.keyup(ev(KEYS.Space))).toBeNull();
  });
  it('reports Escape only while the hotkey is held', () => {
    const t = make();
    expect(t.keydown(ev(KEYS.Escape))).toBeNull();
    t.keydown(ev(KEYS.Space, { ctrlKey: true, altKey: true }));
    expect(t.keydown(ev(KEYS.Escape, { ctrlKey: true, altKey: true }))).toBe('escape');
  });
  it('refuses a key the hook has no name for', () => {
    expect(() => new HotkeyTracker(parseHotkey('Ctrl+F12'), KEYS)).toThrow(/no key named F12/);
  });
});
