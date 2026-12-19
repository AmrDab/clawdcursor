/**
 * The push-to-talk hotkey: parsing `--hotkey`, and turning the global key events (uiohook-napi) into "down" (the hotkey
 * is held), "up" (released) and "escape" (Escape pressed while it is held: cancel).
 */

export type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta';
/** `key` is null for a chord of modifiers alone (Ctrl+Win): two or more of them held together. */
export interface Hotkey { mods: Modifier[]; key: string | null }

/** The key names that may be the hotkey's main key: uiohook-napi's UiohookKey names. Escape is reserved for cancel. */
const MAIN_KEYS = new Set([
  'Space', 'Tab', 'Backquote', 'Minus', 'Equal', 'Comma', 'Period', 'Slash', 'Semicolon', 'Quote', 'BracketLeft', 'BracketRight', 'Backslash',
  'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'CapsLock',
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split(''),
]);

const MOD_ALIASES: Record<string, Modifier> = {
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt', opt: 'alt',
  shift: 'shift',
  cmd: 'meta', command: 'meta', meta: 'meta', win: 'meta', windows: 'meta', super: 'meta',
};

const KEY_ALIASES: Record<string, string> = {
  space: 'Space', spacebar: 'Space', tab: 'Tab', backtick: 'Backquote', grave: 'Backquote', backquote: 'Backquote',
  minus: 'Minus', equal: 'Equal', comma: 'Comma', period: 'Period', slash: 'Slash', semicolon: 'Semicolon', quote: 'Quote',
  home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert', delete: 'Delete', capslock: 'CapsLock',
  left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown',
  arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown',
};

/** The hotkey used when `--hotkey` is not given: Ctrl+Win, Ctrl+Cmd on macOS, Ctrl+Super on Linux (held modifiers alone). */
export function defaultHotkey(platform: string = process.platform): string {
  return platform === 'darwin' ? 'Ctrl+Cmd' : platform === 'win32' ? 'Ctrl+Win' : 'Ctrl+Super';
}

/**
 * "Ctrl+Alt+Space" -> { mods: ['ctrl','alt'], key: 'Space' }. At least one modifier (a bare key would be typed into
 * whatever has focus every time it is used), and one main key, not Escape; or two or more modifiers alone ("Ctrl+Win" ->
 * key null). Throws an Error that says what to fix.
 */
export function parseHotkey(spec: string): Hotkey {
  const parts = spec.split('+').map(p => p.trim()).filter(Boolean);
  if (!parts.length) throw new Error('The hotkey is empty: use something like Ctrl+Win or Ctrl+Shift+F9.');
  const mods: Modifier[] = [];
  let key: string | null = null;
  for (const raw of parts) {
    const lower = raw.toLowerCase();
    const mod = MOD_ALIASES[lower];
    if (mod) { if (!mods.includes(mod)) mods.push(mod); continue; }
    if (lower === 'esc' || lower === 'escape') throw new Error('Escape cannot be the hotkey: while the hotkey is held it cancels.');
    const name = KEY_ALIASES[lower] ?? (/^f\d{1,2}$/.test(lower) ? lower.toUpperCase() : raw.length === 1 ? raw.toUpperCase() : raw);
    if (!MAIN_KEYS.has(name)) throw new Error(`Unknown key "${raw}" in the hotkey "${spec}": use modifiers (Ctrl, Alt/Option, Shift, Cmd/Win) and one key (Space, F1-F24, A-Z, 0-9, ...).`);
    if (key) throw new Error(`The hotkey "${spec}" has two main keys (${key} and ${name}): use modifiers plus one key.`);
    key = name;
  }
  if (!key && mods.length < 2) throw new Error(`The hotkey "${spec}" is one modifier alone: add a second modifier (for example Ctrl+Win) or a key (for example ${spec}+Space).`);
  if (!key) return { mods, key: null };
  if (!mods.length) throw new Error(`The hotkey "${spec}" has no modifier: a bare key would be typed into the focused window. Add Ctrl, Alt/Option, Shift or Cmd/Win.`);
  return { mods, key };
}

/**
 * Why this hotkey must not be used, or null. Known clashes only: another program or the OS already owns the chord, or it is
 * too easy to press by accident. Said to the person, so each reason is a sentence.
 */
export function hotkeyClash(h: Hotkey, platform: string = process.platform): string | null {
  const has = (...m: Modifier[]) => m.every(x => h.mods.includes(x));
  const only = (...m: Modifier[]) => has(...m) && h.mods.length === m.length;
  if (h.key === 'F24' && has('ctrl', 'meta')) return 'Ctrl+Win+F24 is Windows\' touchpad toggle: no hotkey can combine F24 with Ctrl and Win.';
  if (only('ctrl', 'alt') && h.key === 'Space') return 'Ctrl+Alt+Space is the quick entry of the Claude desktop app, which would open each time you talk.';
  if (platform === 'win32' && only('meta') && h.key === 'L') return 'Win+L locks the PC.';
  if (only('alt') && h.key === 'F4') return 'Alt+F4 closes the window in front.';
  if (only('alt') && h.key === 'Tab') return 'Alt+Tab switches windows.';
  if (only('ctrl', 'alt') && h.key === 'Delete') return 'Ctrl+Alt+Delete is the security screen.';
  if (h.key && /^[A-Z0-9]$/.test(h.key) && h.mods.length < 2) return `${describeHotkey(h, platform)} is a shortcut in most programs, and a letter or digit with one modifier is too easy to press by accident: use two or more modifiers with it, or Ctrl+Win.`;
  return null;
}

/** How the hotkey reads in the terminal: Ctrl+Win, Ctrl+Alt+Space (macOS: Ctrl+Option+Space). */
export function describeHotkey(h: Hotkey, platform: string = process.platform): string {
  const label: Record<Modifier, string> = {
    ctrl: 'Ctrl', alt: platform === 'darwin' ? 'Option' : 'Alt', shift: 'Shift', meta: platform === 'darwin' ? 'Cmd' : platform === 'win32' ? 'Win' : 'Super',
  };
  const order: Modifier[] = ['ctrl', 'alt', 'shift', 'meta'];
  return [...order.filter(m => h.mods.includes(m)).map(m => label[m]), ...(h.key ? [h.key] : [])].join('+');
}

export interface KeyEvent { keycode: number; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }
/** `abandon`: another key was pressed during a modifier-only chord (Ctrl+Win+D is Windows' own): drop the recording. */
/**
 * `arm`: the first required modifier of a chord went down (the microphone can start warming up); `disarm`: the chord will
 * not form after all (released alone, or another key joined: Ctrl+C), so what was heard is thrown away.
 */
export type HotkeyEvent = 'down' | 'up' | 'escape' | 'abandon' | 'arm' | 'disarm';

/** UiohookKey's key names -> keycodes (the module's own table is handed in, so none is copied here). */
export type KeyMap = Record<string, number>;

const MOD_KEYS: Record<Modifier, string[]> = {
  ctrl: ['Ctrl', 'CtrlRight'], alt: ['Alt', 'AltRight'], shift: ['Shift', 'ShiftRight'], meta: ['Meta', 'MetaRight'],
};
const FLAG: Record<Modifier, keyof KeyEvent> = { ctrl: 'ctrlKey', alt: 'altKey', shift: 'shiftKey', meta: 'metaKey' };

/**
 * Held-state of one hotkey.
 *
 * With a main key it starts when that key goes down with every required modifier held, ends when the key or a required
 * modifier is released, and reports Escape (once) while held. Key auto-repeat is ignored.
 *
 * A modifier-only chord (key null) tracks the keys physically down: it starts when every required modifier is down (either
 * side), ends when any is released, and while held reports Escape, and 'abandon' for any other non-modifier key (Windows'
 * own Ctrl+Win+D and so on). Extra modifiers are ignored. After an abandon, or when a key was already down as the chord
 * was formed, nothing fires until every required modifier has been released. F24 events are ignored.
 */
export class HotkeyTracker {
  private held = false;
  private abandoned = false;
  private armed = false;
  private readonly down = new Set<number>();
  private readonly main: number | null;
  private readonly escape: number;
  private readonly f24: number | undefined;
  private readonly modCodes: Set<number>;
  private readonly families: Record<Modifier, Set<number>>;
  private readonly required: number[][];

  constructor(private readonly hotkey: Hotkey, keys: KeyMap) {
    if (hotkey.key === null) this.main = null;
    else {
      const code = keys[hotkey.key];
      if (typeof code !== 'number') throw new Error(`This keyboard hook has no key named ${hotkey.key}.`);
      this.main = code;
    }
    this.escape = keys.Escape;
    this.f24 = keys.F24;
    const codes = (m: Modifier) => MOD_KEYS[m].map(n => keys[n]).filter((c): c is number => typeof c === 'number');
    this.families = { ctrl: new Set(codes('ctrl')), alt: new Set(codes('alt')), shift: new Set(codes('shift')), meta: new Set(codes('meta')) };
    this.required = hotkey.mods.map(codes);
    this.modCodes = new Set(this.required.flat());
  }

  get isHeld(): boolean { return this.held; }

  private isModifier(code: number): boolean { return Object.values(this.families).some(f => f.has(code)); }
  private familyDown(codes: number[]): boolean { return codes.some(c => this.down.has(c)); }

  keydown(e: KeyEvent): HotkeyEvent | null {
    if (e.keycode === this.f24) return null;
    if (this.main === null) return this.chordDown(e);
    if (this.held) return e.keycode === this.escape ? 'escape' : null;
    if (e.keycode !== this.main) return null;
    if (!this.hotkey.mods.every(m => e[FLAG[m]])) return null;
    this.held = true;
    return 'down';
  }

  keyup(e: KeyEvent): HotkeyEvent | null {
    if (e.keycode === this.f24) return null;
    if (this.main === null) return this.chordUp(e);
    if (!this.held) return null;
    if (e.keycode !== this.main && !this.modCodes.has(e.keycode)) return null;
    this.held = false;
    return 'up';
  }

  private chordDown(e: KeyEvent): HotkeyEvent | null {
    const repeat = this.down.has(e.keycode);
    this.down.add(e.keycode);
    if (repeat) return null;
    if (!this.isModifier(e.keycode)) {
      if (this.held) {
        if (e.keycode === this.escape) return 'escape';
        this.held = false; this.abandoned = true;
        return 'abandon';
      }
      this.abandoned = true;   // a key is down: forming the chord now is not a hold-to-talk
      if (this.armed) { this.armed = false; return 'disarm'; }
      return null;
    }
    if (this.held || this.abandoned) return null;
    if (!this.required.every(f => this.familyDown(f))) {
      if (this.armed || !this.modCodes.has(e.keycode)) return null;
      this.armed = true;
      return 'arm';
    }
    this.armed = false;
    this.held = true;
    return 'down';
  }

  private chordUp(e: KeyEvent): HotkeyEvent | null {
    this.down.delete(e.keycode);
    let out: HotkeyEvent | null = null;
    if (this.held && !this.required.every(f => this.familyDown(f))) { this.held = false; out = 'up'; }
    if (this.abandoned && !this.required.some(f => this.familyDown(f))) this.abandoned = false;
    if (this.armed && !this.required.some(f => this.familyDown(f))) { this.armed = false; out = 'disarm'; }
    return out;
  }
}

/**
 * Reads a chord the person presses, for "Change hotkey": the keys held are collected until the first one is released, then the
 * chord is named as parseHotkey reads it. Escape cancels. The caller checks the name (parseHotkey, hotkeyClash).
 */
export class ChordCapture {
  private readonly names = new Map<number, string>();
  private readonly mods = new Set<Modifier>();
  private main: string | null = null;
  private any = false;
  private readonly escape: number;
  private readonly families: [Modifier, Set<number>][];

  constructor(keys: KeyMap) {
    this.escape = keys.Escape;
    for (const name of Object.keys(keys)) if (MAIN_KEYS.has(name)) this.names.set(keys[name], name);
    this.families = (Object.keys(MOD_KEYS) as Modifier[]).map(m => [m, new Set(MOD_KEYS[m].map(n => keys[n]).filter((c): c is number => typeof c === 'number'))]);
  }

  /** 'cancel' for Escape. */
  keydown(e: KeyEvent): 'cancel' | null {
    if (e.keycode === this.escape) return 'cancel';
    this.any = true;
    for (const [m, f] of this.families) if (f.has(e.keycode) || e[FLAG[m]]) this.mods.add(m);
    const name = this.names.get(e.keycode);
    if (name) this.main = name;
    return null;
  }

  /** The chord, when the first key of it goes up. */
  keyup(): string | null {
    if (!this.any) return null;
    const order: Modifier[] = ['ctrl', 'alt', 'shift', 'meta'];
    return [...order.filter(m => this.mods.has(m)).map(m => m[0].toUpperCase() + m.slice(1)), ...(this.main ? [this.main] : [])].join('+');
  }
}
