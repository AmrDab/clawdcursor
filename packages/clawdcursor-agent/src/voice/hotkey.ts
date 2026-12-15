/**
 * The push-to-talk hotkey: parsing `--hotkey`, and turning the global key events (uiohook-napi) into "down" (the hotkey
 * is held), "up" (released) and "escape" (Escape pressed while it is held: cancel).
 */

export type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta';
export interface Hotkey { mods: Modifier[]; key: string }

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

/** The hotkey used when `--hotkey` is not given: Ctrl+Alt+Space, Ctrl+Option+Space on macOS. */
export function defaultHotkey(platform: string = process.platform): string {
  return platform === 'darwin' ? 'Ctrl+Option+Space' : 'Ctrl+Alt+Space';
}

/**
 * "Ctrl+Alt+Space" -> { mods: ['ctrl','alt'], key: 'Space' }. At least one modifier (a bare key would be typed into
 * whatever has focus every time it is used), exactly one main key, and not Escape. Throws an Error that says what to fix.
 */
export function parseHotkey(spec: string): Hotkey {
  const parts = spec.split('+').map(p => p.trim()).filter(Boolean);
  if (!parts.length) throw new Error('The hotkey is empty: use something like Ctrl+Alt+Space.');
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
  if (!key) throw new Error(`The hotkey "${spec}" has no main key: add one, for example ${spec}+Space.`);
  if (!mods.length) throw new Error(`The hotkey "${spec}" has no modifier: a bare key would be typed into the focused window. Add Ctrl, Alt/Option, Shift or Cmd/Win.`);
  return { mods, key };
}

/** How the hotkey reads in the terminal: Ctrl+Alt+Space (macOS: Ctrl+Option+Space). */
export function describeHotkey(h: Hotkey, platform: string = process.platform): string {
  const label: Record<Modifier, string> = {
    ctrl: 'Ctrl', alt: platform === 'darwin' ? 'Option' : 'Alt', shift: 'Shift', meta: platform === 'darwin' ? 'Cmd' : platform === 'win32' ? 'Win' : 'Super',
  };
  const order: Modifier[] = ['ctrl', 'alt', 'shift', 'meta'];
  return [...order.filter(m => h.mods.includes(m)).map(m => label[m]), h.key].join('+');
}

export interface KeyEvent { keycode: number; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }
export type HotkeyEvent = 'down' | 'up' | 'escape';

/** UiohookKey's key names -> keycodes (the module's own table is handed in, so none is copied here). */
export type KeyMap = Record<string, number>;

const MOD_KEYS: Record<Modifier, string[]> = {
  ctrl: ['Ctrl', 'CtrlRight'], alt: ['Alt', 'AltRight'], shift: ['Shift', 'ShiftRight'], meta: ['Meta', 'MetaRight'],
};
const FLAG: Record<Modifier, keyof KeyEvent> = { ctrl: 'ctrlKey', alt: 'altKey', shift: 'shiftKey', meta: 'metaKey' };

/**
 * Held-state of one hotkey. It starts when the main key goes down with every required modifier held, ends when the main
 * key or a required modifier is released, and reports Escape (once) while it is held. Key auto-repeat is ignored.
 */
export class HotkeyTracker {
  private held = false;
  private readonly main: number;
  private readonly escape: number;
  private readonly modCodes: Set<number>;

  constructor(private readonly hotkey: Hotkey, keys: KeyMap) {
    const code = keys[hotkey.key];
    if (typeof code !== 'number') throw new Error(`This keyboard hook has no key named ${hotkey.key}.`);
    this.main = code;
    this.escape = keys.Escape;
    this.modCodes = new Set(hotkey.mods.flatMap(m => MOD_KEYS[m].map(n => keys[n]).filter((c): c is number => typeof c === 'number')));
  }

  get isHeld(): boolean { return this.held; }

  keydown(e: KeyEvent): HotkeyEvent | null {
    if (this.held) return e.keycode === this.escape ? 'escape' : null;
    if (e.keycode !== this.main) return null;
    if (!this.hotkey.mods.every(m => e[FLAG[m]])) return null;
    this.held = true;
    return 'down';
  }

  keyup(e: KeyEvent): HotkeyEvent | null {
    if (!this.held) return null;
    if (e.keycode !== this.main && !this.modCodes.has(e.keycode)) return null;
    this.held = false;
    return 'up';
  }
}
