/**
 * The global keys on macOS, from a small Swift helper (core's scripts/mac/keywatch.swift) instead of uiohook-napi:
 * libuiohook's macOS hook does a dispatch_sync onto the GCD main queue for every key press, and Node never drains that
 * queue, so the hook froze at the first key and uIOhook.stop() hung the process at shutdown.
 *
 * The helper prints `d <code>` / `u <code>` (macOS virtual key codes, kVK_*) per key event, and `ready` once its listen-only
 * tap is live. Here the codes become uiohook-shaped events, so the same HotkeyTracker / ChordCapture read them.
 *
 * So that the helper never prints what is typed, it reports by code only the modifiers, Escape and the keys named to it on
 * its stdin (`watch <code>,<code>`: the hotkey's own keys); every other key is `d *` / `u *`, which becomes an event with
 * ANY_KEY_CODE: enough for the tracker to see "another key" (Ctrl+C abandons a Ctrl+Cmd hold). `capture on` / `capture off`
 * switches every key to a code while "Change hotkey" reads a chord.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'child_process';
import type { KeyEvent, KeyMap } from './hotkey';

/** kVK_* (HIToolbox Events.h) -> UiohookKey name. Keys the hotkey cannot use (keypad, media) are left out: they are ignored. */
export const MAC_KEY_NAMES: Record<number, string> = {
  0: 'A', 1: 'S', 2: 'D', 3: 'F', 4: 'H', 5: 'G', 6: 'Z', 7: 'X', 8: 'C', 9: 'V', 11: 'B', 12: 'Q', 13: 'W', 14: 'E', 15: 'R',
  16: 'Y', 17: 'T', 18: '1', 19: '2', 20: '3', 21: '4', 22: '6', 23: '5', 24: 'Equal', 25: '9', 26: '7', 27: 'Minus', 28: '8', 29: '0',
  30: 'BracketRight', 31: 'O', 32: 'U', 33: 'BracketLeft', 34: 'I', 35: 'P', 36: 'Enter', 37: 'L', 38: 'J', 39: 'Quote', 40: 'K',
  41: 'Semicolon', 42: 'Backslash', 43: 'Comma', 44: 'Slash', 45: 'N', 46: 'M', 47: 'Period', 48: 'Tab', 49: 'Space', 50: 'Backquote',
  51: 'Backspace', 53: 'Escape',
  54: 'MetaRight', 55: 'Meta', 56: 'Shift', 57: 'CapsLock', 58: 'Alt', 59: 'Ctrl', 60: 'ShiftRight', 61: 'AltRight', 62: 'CtrlRight',
  64: 'F17', 79: 'F18', 80: 'F19', 90: 'F20',
  96: 'F5', 97: 'F6', 98: 'F7', 99: 'F3', 100: 'F8', 101: 'F9', 103: 'F11', 105: 'F13', 106: 'F16', 107: 'F14', 109: 'F10', 111: 'F12',
  113: 'F15', 115: 'Home', 116: 'PageUp', 117: 'Delete', 118: 'F4', 119: 'End', 120: 'F2', 121: 'PageDown', 122: 'F1',
  123: 'ArrowLeft', 124: 'ArrowRight', 125: 'ArrowDown', 126: 'ArrowUp',
};

/** The keycode of a key the helper reported without its code (`d *`): no hotkey can use it, so a tracker reads it as another key. */
export const ANY_KEY_CODE = -1;

/** One line of the helper's output: a key event (`code` null for `*`, some other key), 'ready', or null for anything else. */
export type WatcherLine = { type: 'key'; down: boolean; code: number | null } | { type: 'ready' } | null;
export function parseWatcherLine(line: string): WatcherLine {
  const t = line.trim();
  if (t === 'ready') return { type: 'ready' };
  const m = /^([du]) (\d{1,3}|\*)$/.exec(t);
  return m ? { type: 'key', down: m[1] === 'd', code: m[2] === '*' ? null : Number(m[2]) } : null;
}

const MAC_CODE_OF: Record<string, number> = Object.fromEntries(Object.entries(MAC_KEY_NAMES).map(([code, name]) => [name, Number(code)]));

/** The line that tells the helper which keys to report by code: the key names (uiohook's) as macOS codes; unknown names are left out. */
export function watchLine(names: string[]): string {
  const codes = names.map(n => MAC_CODE_OF[n]).filter((c): c is number => typeof c === 'number');
  return codes.length ? `watch ${codes.join(',')}\n` : 'watch\n';
}

/** Turns macOS key codes into uiohook-shaped events, with the modifier flags of the keys held. */
export function macEventMaker(keys: KeyMap): (down: boolean, code: number | null) => KeyEvent | null {
  const name = (code: number) => MAC_KEY_NAMES[code];
  const codeOf = (n: string) => keys[n];
  const heldMods = new Set<number>();
  const flag = (...names: string[]) => names.some(n => heldMods.has(codeOf(n)));
  const flags = () => ({ ctrlKey: flag('Ctrl', 'CtrlRight'), altKey: flag('Alt', 'AltRight'), shiftKey: flag('Shift', 'ShiftRight'), metaKey: flag('Meta', 'MetaRight') });
  return (down, code) => {
    if (code === null) return { keycode: ANY_KEY_CODE, ...flags() };
    const n = name(code);
    const keycode = n === undefined ? undefined : codeOf(n);
    if (keycode === undefined) return null;
    if (/^(Ctrl|Alt|Shift|Meta)(Right)?$/.test(n)) { if (down) heldMods.add(keycode); else heldMods.delete(keycode); }
    return { keycode, ...flags() };
  };
}

export interface MacKeyDeps {
  /** Core's built key watcher (CoreContext.macKeyWatcher). Absent in an older core. */
  watcher?: () => Promise<string | null>;
  spawn?: typeof nodeSpawn;
  /** One line for the person (the hotkey is off, and why). */
  say?: (line: string) => void;
}

/** What createHook reads keys from: uiohook on Windows and Linux, the Swift watcher here. */
export interface KeySource {
  start(down: (e: KeyEvent) => void, up: (e: KeyEvent) => void): void;
  stop(): void;
  /** macOS only: the key names (uiohook's) the helper reports by code, besides modifiers and Escape. Before start() is fine. */
  setWatched?(names: string[]): void;
  /** macOS only: report every key by code (on) while a chord is being captured, or only the watched ones (off). */
  setCapture?(on: boolean): void;
}

export function createMacKeySource(keys: KeyMap, deps: MacKeyDeps = {}): KeySource {
  const spawn = deps.spawn ?? nodeSpawn;
  const say = deps.say ?? ((l: string) => { process.stderr.write(`${l}\n`); });
  let child: ChildProcess | null = null;
  let stopped = false;
  let watched: string[] | null = null;
  let capture = false;
  const write = (line: string) => { try { child?.stdin?.write(line); } catch { /* it exited */ } };
  return {
    setWatched(names) { watched = names; write(watchLine(names)); },
    setCapture(on) { if (capture === on) return; capture = on; write(`capture ${on ? 'on' : 'off'}\n`); },
    start(down, up) {
      const off = (why: string) => { if (!stopped) say(`The push-to-talk hotkey is off: ${why}. Realtime keeps running without it.`); };
      void (async () => {
        if (!deps.watcher) return off('this clawdcursor is too old to build the macOS key watcher: update clawdcursor');
        let bin: string | null = null;
        try { bin = await deps.watcher(); } catch { /* reported below */ }
        if (stopped) return;
        if (!bin) return off('the macOS key watcher could not be built: install the Xcode Command Line Tools (run `xcode-select --install`), then restart realtime');
        let ready = false;
        let lastErr = '';
        const make = macEventMaker(keys);
        let proc: ChildProcess;
        try { proc = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return off(`the key watcher would not start (${(e as Error).message})`); }
        child = proc;
        proc.stdin?.on('error', () => { /* it exited */ });
        if (watched) write(watchLine(watched));
        if (capture) write('capture on\n');
        let buf = '';
        proc.stdout?.on('data', (d: Buffer | string) => {
          buf += String(d);
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const parsed = parseWatcherLine(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
            if (parsed?.type === 'ready') ready = true;
            else if (parsed?.type === 'key') {
              const e = make(parsed.down, parsed.code);
              if (e) (parsed.down ? down : up)(e);
            }
          }
        });
        let warned = false;
        proc.stderr?.on('data', (d: Buffer | string) => {
          for (const l of String(d).split('\n').map(x => x.trim()).filter(Boolean)) {
            const w = /^keywatch: warn: (.+)$/.exec(l);
            if (w) { if (!warned && !stopped) { warned = true; say(`The push-to-talk hotkey may not work: ${w[1]}.`); } }   // it runs: a hint, once
            else lastErr = l;
          }
        });
        proc.on('error', e => off(`the key watcher would not start (${e.message})`));
        proc.on('exit', code => {
          if (stopped) return;
          off(lastErr || `the key watcher exited (${code === null ? 'killed' : `code ${code}`})${ready ? '' : ' before it was ready'}: allow Input Monitoring for your terminal in System Settings > Privacy & Security`);
        });
      })();
    },
    stop() {
      stopped = true;
      const c = child;
      child = null;
      try { c?.stdin?.destroy(); } catch { /* gone */ }
      try { c?.kill('SIGTERM'); } catch { /* gone */ }
    },
  };
}
