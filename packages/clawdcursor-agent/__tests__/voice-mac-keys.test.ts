/** The macOS key watcher (a Swift helper) in place of uiohook-napi's hook, which deadlocks there. */
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { createHook } from '../src/voice/engine';
import { MAC_KEY_NAMES, createMacKeySource, macEventMaker, parseWatcherLine } from '../src/voice/mac-keys';

// uiohook's own keycodes (the values it reports), as the hook's key table.
const KEYS: Record<string, number> = { Escape: 1, Ctrl: 29, CtrlRight: 3613, Alt: 56, AltRight: 3640, Shift: 42, ShiftRight: 54, Meta: 3675, MetaRight: 3676, Space: 57, A: 30, F24: 107, F1: 59, Enter: 28, Backspace: 14, ArrowLeft: 57419 };

function fakeChild() {
  const c: any = new EventEmitter();
  c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.stdin = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  c.kill = vi.fn();
  return c;
}
const tick = () => new Promise(r => setImmediate(r));

function darwinHook(spec = 'Ctrl+Cmd', over: { watcher?: () => Promise<string | null>; say?: (l: string) => void } = {}) {
  const u = Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn(), keyTap: vi.fn() });
  const child = fakeChild();
  const spawn = vi.fn(() => child);
  const say = over.say ?? vi.fn();
  const hook = createHook(() => ({ uIOhook: u, UiohookKey: KEYS }), spec, 'darwin', { watcher: over.watcher ?? (async () => '/bin/keywatch'), spawn: spawn as any, say });
  return { u, child, spawn, say, hook };
}
const send = (child: any, ...lines: string[]) => child.stdout.emit('data', Buffer.from(lines.map(l => `${l}\n`).join('')));

describe('watcher output lines', () => {
  it('reads key events and ready, ignores the rest', () => {
    expect(parseWatcherLine('d 59')).toEqual({ type: 'key', down: true, code: 59 });
    expect(parseWatcherLine('u 55\r')).toEqual({ type: 'key', down: false, code: 55 });
    expect(parseWatcherLine('ready')).toEqual({ type: 'ready' });
    for (const bad of ['', 'x 1', 'd', 'd abc', 'd 1 2', 'd -3', 'keywatch: noise']) expect(parseWatcherLine(bad)).toBeNull();
  });
});

describe('macOS key codes', () => {
  it('map to uiohook names that exist, one name per code', () => {
    for (const n of Object.values(MAC_KEY_NAMES)) expect(typeof n).toBe('string');
    expect(MAC_KEY_NAMES[59]).toBe('Ctrl'); expect(MAC_KEY_NAMES[62]).toBe('CtrlRight');
    expect(MAC_KEY_NAMES[55]).toBe('Meta'); expect(MAC_KEY_NAMES[54]).toBe('MetaRight');
    expect(MAC_KEY_NAMES[58]).toBe('Alt'); expect(MAC_KEY_NAMES[61]).toBe('AltRight');
    expect(MAC_KEY_NAMES[56]).toBe('Shift'); expect(MAC_KEY_NAMES[60]).toBe('ShiftRight');
    expect(MAC_KEY_NAMES[49]).toBe('Space'); expect(MAC_KEY_NAMES[53]).toBe('Escape');
    expect(MAC_KEY_NAMES[0]).toBe('A'); expect(MAC_KEY_NAMES[122]).toBe('F1'); expect(MAC_KEY_NAMES[36]).toBe('Enter'); expect(MAC_KEY_NAMES[51]).toBe('Backspace');
  });
  it('covers A-Z, 0-9, F1-F20 and the arrows', () => {
    const names = new Set(Object.values(MAC_KEY_NAMES));
    for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') expect(names.has(c)).toBe(true);
    for (let i = 1; i <= 20; i++) expect(names.has(`F${i}`)).toBe(true);
    for (const n of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab', 'Space', 'Escape', 'Enter', 'Backspace']) expect(names.has(n)).toBe(true);
    expect(Object.keys(MAC_KEY_NAMES).length).toBe(names.size);
  });
  it('become uiohook events whose flags follow the modifiers held; unknown codes are dropped', () => {
    const make = macEventMaker(KEYS);
    expect(make(true, 59)).toMatchObject({ keycode: 29, ctrlKey: true, metaKey: false });
    expect(make(true, 54)).toMatchObject({ keycode: 3676, ctrlKey: true, metaKey: true });
    expect(make(false, 59)).toMatchObject({ keycode: 29, ctrlKey: false, metaKey: true });
    expect(make(true, 200)).toBeNull();
    expect(make(true, 63)).toBeNull();   // fn: not a key the hotkey knows
  });
});

describe('createHook on macOS', () => {
  it('Ctrl+Cmd: the chord is seen as arm, down, up, and uiohook never starts', async () => {
    const { u, child, spawn, hook } = darwinHook();
    const seen: string[] = [];
    hook.start(e => seen.push(e));
    await tick();
    expect(spawn).toHaveBeenCalledWith('/bin/keywatch', [], expect.anything());
    send(child, 'ready', 'd 59', 'd 55', 'u 55', 'u 59');
    expect(seen).toEqual(['arm', 'down', 'up']);
    expect(u.start).not.toHaveBeenCalled();
    expect(u.listenerCount('keydown')).toBe(0);
  });
  it('right-hand keys count, and a line split across chunks is joined', async () => {
    const { child, hook } = darwinHook();
    const seen: string[] = [];
    hook.start(e => seen.push(e));
    await tick();
    child.stdout.emit('data', Buffer.from('d 6'));
    child.stdout.emit('data', Buffer.from('2\nd 54\nu 54\nu 62\n'));
    expect(seen).toEqual(['arm', 'down', 'up']);
  });
  it('typing letters does not stop it: a second tap still works', async () => {
    const { child, hook } = darwinHook();
    const seen: string[] = [];
    hook.start(e => seen.push(e));
    await tick();
    send(child, 'd 59', 'd 55', 'u 55', 'u 59', 'd 0', 'u 0', 'd 11', 'u 11', 'd 59', 'd 55', 'u 55', 'u 59');
    expect(seen).toEqual(['arm', 'down', 'up', 'arm', 'down', 'up']);
  });
  it('a main-key hotkey (Ctrl+Cmd+Space) reads the flags of the modifiers held', async () => {
    const { child, hook } = darwinHook('Ctrl+Cmd+Space');
    const seen: string[] = [];
    hook.start(e => seen.push(e));
    await tick();
    send(child, 'd 59', 'd 55', 'd 49', 'd 53', 'u 49');
    expect(seen).toEqual(['down', 'escape', 'up']);
  });
  it('capture reads the chord pressed; rebind switches to another', async () => {
    const { child, hook } = darwinHook('Ctrl+Cmd');
    const seen: string[] = [];
    hook.start(e => seen.push(e));
    await tick();
    const got: (string | null)[] = [];
    hook.capture!(s => got.push(s));
    send(child, 'd 59', 'd 58', 'd 49', 'u 49');
    expect(got).toEqual(['Ctrl+Alt+Space']);
    expect(seen).toEqual([]);
    hook.rebind!('Alt+Shift');
    send(child, 'u 58', 'u 59', 'd 58', 'd 56');
    expect(seen).toEqual(['arm', 'down']);
  });
  it('stop() kills the helper with SIGTERM at once and never calls uiohook', async () => {
    const { u, child, hook } = darwinHook();
    hook.start(() => {});
    await tick();
    hook.stop();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(child.stdin.destroy).toHaveBeenCalled();
    expect(u.stop).not.toHaveBeenCalled();
  });
  it('stop() before the helper is built spawns nothing', async () => {
    let release: (p: string | null) => void = () => {};
    const { spawn, hook } = darwinHook('Ctrl+Cmd', { watcher: () => new Promise(r => { release = r; }) });
    hook.start(() => {});
    hook.stop();
    release('/bin/keywatch');
    await tick();
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('the hotkey cannot start on macOS: one clear line, no crash', () => {
  const lines = async (over: Parameters<typeof darwinHook>[1], act?: (c: any) => void) => {
    const said: string[] = [];
    const { child, hook, spawn } = darwinHook('Ctrl+Cmd', { ...over, say: l => said.push(l) });
    expect(() => hook.start(() => {})).not.toThrow();
    await tick();
    act?.(child);
    return { said, spawn };
  };
  it('the watcher could not be built (no swiftc)', async () => {
    const { said, spawn } = await lsNull();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/xcode-select --install/);
    expect(said[0]).toMatch(/keeps running/);
    expect(spawn).not.toHaveBeenCalled();
    async function lsNull() { return lines({ watcher: async () => null }); }
  });
  it('building it threw', async () => {
    const { said } = await lines({ watcher: async () => { throw new Error('boom'); } });
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/could not be built/);
  });
  it('an older core that has no watcher function', async () => {
    const said: string[] = [];
    const u = Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn() });
    const hook = createHook(() => ({ uIOhook: u, UiohookKey: KEYS }), 'Ctrl+Cmd', 'darwin', { say: l => said.push(l) });
    hook.start(() => {});
    await tick();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/update clawdcursor/);
    expect(u.start).not.toHaveBeenCalled();
  });
  it('no Input Monitoring: the helper says so and exits 1', async () => {
    const { said } = await lines({}, c => { c.stderr.emit('data', Buffer.from('keywatch: cannot watch the keyboard: allow Input Monitoring for your terminal\n')); c.emit('exit', 1); });
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/Input Monitoring/);
  });
  it('the helper dies without a word', async () => {
    const { said } = await lines({}, c => c.emit('exit', 1));
    expect(said[0]).toMatch(/exited \(code 1\) before it was ready.*Input Monitoring/);
  });
  it('the helper cannot be run', async () => {
    const { said } = await lines({}, c => c.emit('error', new Error('spawn EACCES')));
    expect(said[0]).toMatch(/would not start \(spawn EACCES\)/);
  });
  it('a stop is not reported as a failure', async () => {
    const said: string[] = [];
    const child = fakeChild();
    const src = createMacKeySource(KEYS, { watcher: async () => '/x', spawn: (() => child) as any, say: l => said.push(l) });
    src.start(() => {}, () => {});
    await tick();
    src.stop();
    child.emit('exit', null);
    expect(said).toEqual([]);
  });
});

describe('other platforms keep uiohook', () => {
  it('win32 and linux start uIOhook and never spawn the watcher', () => {
    for (const platform of ['win32', 'linux']) {
      const u = Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn(), keyTap: vi.fn() });
      const spawn = vi.fn();
      const hook = createHook(() => ({ uIOhook: u, UiohookKey: KEYS }), 'Ctrl+Alt+Space', platform, { watcher: async () => '/x', spawn: spawn as any });
      hook.start(() => {});
      expect(u.start).toHaveBeenCalled();
      hook.stop();
      expect(u.stop).toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
    }
  });
});
