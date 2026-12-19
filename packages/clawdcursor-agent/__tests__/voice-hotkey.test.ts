import { describe, it, expect } from 'vitest';
import { ChordCapture, HotkeyTracker, defaultHotkey, describeHotkey, parseHotkey, type KeyEvent , hotkeyClash } from '../src/voice/hotkey';

const KEYS = { Space: 57, Escape: 1, F9: 67, A: 30, Ctrl: 29, CtrlRight: 3613, Alt: 56, AltRight: 3640, Shift: 42, ShiftRight: 54, Meta: 3675, MetaRight: 3676, F24: 107, D: 32 };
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
    expect(() => parseHotkey('Ctrl')).toThrow(/one modifier alone/);
    expect(() => parseHotkey('Ctrl+A+B')).toThrow(/two main keys/);
    expect(() => parseHotkey('Ctrl+Banana')).toThrow(/Unknown key/);
    expect(() => parseHotkey('')).toThrow(/empty/);
    expect(() => parseHotkey('Ctrl+Escape')).toThrow(/Escape/);
  });
  it('accepts two or more modifiers alone as a chord', () => {
    expect(parseHotkey('Ctrl+Win')).toEqual({ mods: ['ctrl', 'meta'], key: null });
    expect(parseHotkey('control+cmd+shift')).toEqual({ mods: ['ctrl', 'meta', 'shift'], key: null });
    expect(() => parseHotkey('Win')).toThrow(/second modifier/);
    expect(() => parseHotkey('Ctrl+Ctrl')).toThrow(/one modifier alone/);
  });
  it('defaults to Ctrl+Win, Ctrl+Cmd on macOS, Ctrl+Super on Linux (all parse as chords)', () => {
    expect(defaultHotkey('win32')).toBe('Ctrl+Win');
    expect(defaultHotkey('darwin')).toBe('Ctrl+Cmd');
    expect(defaultHotkey('linux')).toBe('Ctrl+Super');
    for (const p of ['win32', 'linux', 'darwin']) expect(parseHotkey(defaultHotkey(p)).key).toBeNull();
  });
  it('is shown the way the platform names its keys', () => {
    expect(describeHotkey(parseHotkey('Ctrl+Alt+Space'), 'win32')).toBe('Ctrl+Alt+Space');
    expect(describeHotkey(parseHotkey('Ctrl+Win'), 'win32')).toBe('Ctrl+Win');
    expect(describeHotkey(parseHotkey('Ctrl+Win'), 'darwin')).toBe('Ctrl+Cmd');
    expect(describeHotkey(parseHotkey('Ctrl+Win'), 'linux')).toBe('Ctrl+Super');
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

describe('hotkey tracker: a chord of modifiers alone (Ctrl+Win)', () => {
  const make = () => new HotkeyTracker(parseHotkey('Ctrl+Win'), KEYS);
  const down = (t: HotkeyTracker, code: number) => t.keydown(ev(code));
  const up = (t: HotkeyTracker, code: number) => t.keyup(ev(code));

  it('is down once both are down, in either order, and up when either is released', () => {
    const t = make();
    expect(down(t, KEYS.Ctrl)).toBe('arm');
    expect(down(t, KEYS.Meta)).toBe('down');
    expect(up(t, KEYS.Meta)).toBe('up');
    expect(up(t, KEYS.Ctrl)).toBeNull();
    expect(down(t, KEYS.Meta)).toBe('arm');
    expect(down(t, KEYS.Ctrl)).toBe('down');
    expect(up(t, KEYS.Ctrl)).toBe('up');
  });
  it('either side of a modifier counts', () => {
    const t = make();
    down(t, KEYS.CtrlRight);
    expect(down(t, KEYS.MetaRight)).toBe('down');
    expect(up(t, KEYS.CtrlRight)).toBe('up');
  });
  it('stays held while one side is released but the other is still down', () => {
    const t = make();
    down(t, KEYS.Ctrl); down(t, KEYS.CtrlRight); down(t, KEYS.Meta);
    expect(up(t, KEYS.Ctrl)).toBeNull();
    expect(t.isHeld).toBe(true);
    expect(up(t, KEYS.CtrlRight)).toBe('up');
  });
  it('ignores auto-repeat', () => {
    const t = make();
    down(t, KEYS.Ctrl); down(t, KEYS.Meta);
    expect(down(t, KEYS.Meta)).toBeNull();
    expect(down(t, KEYS.Ctrl)).toBeNull();
  });
  it('ignores extra modifiers (Shift, Alt) while held', () => {
    const t = make();
    down(t, KEYS.Ctrl); down(t, KEYS.Meta);
    expect(down(t, KEYS.Shift)).toBeNull();
    expect(down(t, KEYS.Alt)).toBeNull();
    expect(up(t, KEYS.Shift)).toBeNull();
    expect(t.isHeld).toBe(true);
  });
  it('reports Escape while held, and stays held', () => {
    const t = make();
    down(t, KEYS.Ctrl); down(t, KEYS.Meta);
    expect(down(t, KEYS.Escape)).toBe('escape');
    expect(t.isHeld).toBe(true);
  });
  it('abandons on any other key (Ctrl+Win+D), then fires nothing until every modifier is released and pressed again', () => {
    const t = make();
    down(t, KEYS.Ctrl); down(t, KEYS.Meta);
    expect(down(t, KEYS.D)).toBe('abandon');
    expect(t.isHeld).toBe(false);
    expect(up(t, KEYS.D)).toBeNull();
    expect(up(t, KEYS.Meta)).toBeNull();      // no 'up': the hold already ended
    expect(down(t, KEYS.Meta)).toBeNull();    // Ctrl is still down: not a fresh press
    expect(up(t, KEYS.Meta)).toBeNull(); expect(up(t, KEYS.Ctrl)).toBeNull();
    down(t, KEYS.Ctrl);
    expect(down(t, KEYS.Meta)).toBe('down');
  });
  it('ignores F24, our own injected key: no abandon, no up', () => {
    const t = make();
    down(t, KEYS.Ctrl); down(t, KEYS.Meta);
    expect(down(t, KEYS.F24)).toBeNull();
    expect(up(t, KEYS.F24)).toBeNull();
    expect(t.isHeld).toBe(true);
  });
  it('does not start when another key was already down as the chord formed (Ctrl+C, then Win)', () => {
    const t = make();
    down(t, KEYS.Ctrl); down(t, KEYS.A);
    expect(down(t, KEYS.Meta)).toBeNull();
    expect(t.isHeld).toBe(false);
  });
  it('a main-key hotkey ignores F24 too', () => {
    const t = new HotkeyTracker(parseHotkey('Ctrl+Alt+Space'), KEYS);
    t.keydown(ev(KEYS.Space, { ctrlKey: true, altKey: true }));
    expect(t.keyup(ev(KEYS.F24))).toBeNull();
    expect(t.isHeld).toBe(true);
  });
});

describe('hotkey tracker: arming the microphone at the first key of the chord', () => {
  const make = () => new HotkeyTracker(parseHotkey('Ctrl+Win'), KEYS);
  const down = (t: HotkeyTracker, code: number) => t.keydown(ev(code));
  const up = (t: HotkeyTracker, code: number) => t.keyup(ev(code));

  it('arms at the first required modifier, then down when the chord forms (no second arm)', () => {
    const t = make();
    expect(down(t, KEYS.Meta)).toBe('arm');
    expect(down(t, KEYS.Meta)).toBeNull();   // auto-repeat
    expect(down(t, KEYS.Ctrl)).toBe('down');
    expect(up(t, KEYS.Ctrl)).toBe('up');
  });
  it('disarms when that first modifier is released alone', () => {
    const t = make();
    down(t, KEYS.Ctrl);
    expect(up(t, KEYS.Ctrl)).toBe('disarm');
    expect(up(t, KEYS.Ctrl)).toBeNull();
  });
  it('disarms when another key joins (Ctrl+C), and nothing re-arms until the modifier is released', () => {
    const t = make();
    expect(down(t, KEYS.Ctrl)).toBe('arm');
    expect(down(t, KEYS.A)).toBe('disarm');
    expect(down(t, KEYS.Meta)).toBeNull();
    up(t, KEYS.A); up(t, KEYS.Meta); up(t, KEYS.Ctrl);
    expect(down(t, KEYS.Ctrl)).toBe('arm');
  });
  it('does not arm for an extra modifier (Shift), or while a key is already down', () => {
    const t = make();
    expect(down(t, KEYS.Shift)).toBeNull();
    expect(down(t, KEYS.Ctrl)).toBe('arm');
    const u = make();
    down(u, KEYS.A);
    expect(down(u, KEYS.Ctrl)).toBeNull();
  });
  it('a chord with a main key never arms (existing behaviour)', () => {
    const t = new HotkeyTracker(parseHotkey('Ctrl+Alt+Space'), KEYS);
    expect(t.keydown(ev(KEYS.Ctrl, { ctrlKey: true }))).toBeNull();
  });
});

describe('hotkeyClash: known clashes, with the reason', () => {
  const clash = (spec: string, platform = 'win32') => hotkeyClash(parseHotkey(spec), platform);
  it('refuses F24 with Ctrl and Win (the touchpad toggle)', () => {
    expect(clash('Ctrl+Win+F24')).toMatch(/touchpad toggle/);
    expect(clash('Ctrl+Shift+Win+F24')).toMatch(/touchpad/);
    expect(clash('Ctrl+Shift+F24')).toBeNull();
  });
  it('refuses Ctrl+Alt+Space (the Claude desktop app)', () => {
    expect(clash('Ctrl+Alt+Space')).toMatch(/Claude desktop app/);
    expect(clash('Ctrl+Alt+Shift+Space')).toBeNull();
  });
  it('refuses Win+L, Alt+F4, Alt+Tab and Ctrl+Alt+Delete', () => {
    expect(clash('Win+L')).toMatch(/locks the PC/);
    expect(clash('Alt+F4')).toMatch(/closes the window/);
    expect(clash('Alt+Tab')).toMatch(/switches windows/);
    expect(clash('Ctrl+Alt+Delete')).toMatch(/security screen/);
  });
  it('refuses a letter or digit with one modifier, not with two', () => {
    expect(clash('Ctrl+K')).toMatch(/too easy to press by accident/);
    expect(clash('Alt+7')).toMatch(/accident/);
    expect(clash('Ctrl+Alt+K')).toBeNull();
    expect(clash('Ctrl+Shift+9')).toBeNull();
  });
  it('allows the default and ordinary chords', () => {
    for (const s of ['Ctrl+Win', 'Ctrl+Alt+F9', 'Ctrl+Shift+F9', 'Ctrl+Alt+Win']) expect(clash(s)).toBeNull();
    expect(hotkeyClash(parseHotkey('Ctrl+Cmd'), 'darwin')).toBeNull();
  });
});

describe('capturing a chord for "Change hotkey"', () => {
  const keys = { ...KEYS, F1: 59, ArrowLeft: 14 };
  it('names the keys held when the first one goes up, as parseHotkey reads them', () => {
    const c = new ChordCapture(keys);
    expect(c.keydown(ev(KEYS.Ctrl, { ctrlKey: true }))).toBeNull();
    expect(c.keydown(ev(KEYS.Alt, { ctrlKey: true, altKey: true }))).toBeNull();
    expect(c.keydown(ev(KEYS.F9, { ctrlKey: true, altKey: true }))).toBeNull();
    const spec = c.keyup();
    expect(spec).toBe('Ctrl+Alt+F9');
    expect(parseHotkey(spec!)).toEqual({ mods: ['ctrl', 'alt'], key: 'F9' });
  });
  it('modifiers alone (either side) make a modifier-only chord', () => {
    const c = new ChordCapture(keys);
    c.keydown(ev(KEYS.CtrlRight, { ctrlKey: true })); c.keydown(ev(KEYS.MetaRight, { ctrlKey: true, metaKey: true }));
    expect(c.keyup()).toBe('Ctrl+Meta');
  });
  it('Escape cancels; a key released that was never pressed here (from before) is not a chord', () => {
    const c = new ChordCapture(keys);
    expect(c.keyup()).toBeNull();
    expect(c.keydown(ev(KEYS.Escape))).toBe('cancel');
  });
  it('a bare letter is reported as typed, for the caller to refuse', () => {
    const c = new ChordCapture(keys);
    c.keydown(ev(KEYS.A));
    expect(c.keyup()).toBe('A');
  });
});
