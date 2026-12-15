/**
 * #522: a host that starts the server without DISPLAY (the MCP SDK's default env) used to kill it on the first screen
 * call. The display is chosen from the X sockets at start, or the screen tools say what to set. No real X here.
 */
import { describe, it, expect } from 'vitest';
import { chooseLinuxDisplay, lacksDisplay, NO_DISPLAY_MESSAGE } from '../platform/x-display';

type Entry = { uid?: number; socket?: boolean };
/** Names listed in /tmp/.X11-unix; an entry is a socket owned by uid 1000 (this process) unless it says otherwise. */
const deps = (env: Record<string, string>, entries: Record<string, Entry> | Error, platform = 'linux') => ({
  env: env as Record<string, string | undefined>,
  platform,
  listSockets: () => { if (entries instanceof Error) throw entries; return Object.keys(entries); },
  lstat: (name: string) => {
    const e = (entries as Record<string, Entry>)[name];
    return { isSocket: () => e.socket !== false, uid: e.uid ?? 1000 };
  },
  getuid: () => 1000,
});

describe('chooseLinuxDisplay', () => {
  it('uses X0 when it exists, and says which socket and owner', () => {
    const d = deps({ HOME: '/h' }, { X1: {}, X0: {} });
    expect(chooseLinuxDisplay(d)).toEqual({ display: ':0', socket: '/tmp/.X11-unix/X0', uid: 1000 });
    expect(d.env.DISPLAY).toBe(':0');
  });
  it('takes the lowest-numbered socket when X0 is absent', () => {
    const d = deps({}, { X10: {}, X2: {}, X1: {} });
    expect(chooseLinuxDisplay(d)?.display).toBe(':1');
    expect(d.env.DISPLAY).toBe(':1');
  });
  it('ignores entries that are not X sockets by name', () => {
    expect(chooseLinuxDisplay(deps({}, { '.ICE-unix': {}, 'X3-lock': {}, X3: {} }))?.display).toBe(':3');
  });
  it('accepts a root-owned socket and a self-owned one', () => {
    const root = deps({}, { X0: { uid: 0 } });
    expect(chooseLinuxDisplay(root)).toMatchObject({ display: ':0', uid: 0 });
    const mine = deps({}, { X4: { uid: 1000 } });
    expect(chooseLinuxDisplay(mine)).toMatchObject({ display: ':4', uid: 1000 });
  });
  it('skips a socket owned by another user and takes the next one', () => {
    const d = deps({}, { X0: { uid: 2000 }, X1: { uid: 0 } });
    expect(chooseLinuxDisplay(d)?.display).toBe(':1');
  });
  it('leaves DISPLAY unset when the only socket belongs to another user', () => {
    const d = deps({}, { X0: { uid: 2000 } });
    expect(chooseLinuxDisplay(d)).toBeNull();
    expect(d.env.DISPLAY).toBeUndefined();
  });
  it('skips an entry that is not a socket (a file or link)', () => {
    const d = deps({}, { X0: { socket: false }, X2: {} });
    expect(chooseLinuxDisplay(d)?.display).toBe(':2');
    expect(chooseLinuxDisplay(deps({}, { X0: { socket: false } }))).toBeNull();
  });
  it('leaves DISPLAY unset when there is no socket or the directory is missing', () => {
    const a = deps({}, {});
    expect(chooseLinuxDisplay(a)).toBeNull();
    expect(a.env.DISPLAY).toBeUndefined();
    expect(chooseLinuxDisplay(deps({}, new Error('ENOENT')))).toBeNull();
  });
  it('changes nothing when DISPLAY or WAYLAND_DISPLAY is set', () => {
    const a = deps({ DISPLAY: ':5' }, { X0: {} });
    expect(chooseLinuxDisplay(a)).toBeNull();
    expect(a.env.DISPLAY).toBe(':5');
    const b = deps({ WAYLAND_DISPLAY: 'wayland-0' }, { X0: {} });
    expect(chooseLinuxDisplay(b)).toBeNull();
    expect(b.env.DISPLAY).toBeUndefined();
  });
  it('changes nothing on Windows or macOS', () => {
    for (const platform of ['win32', 'darwin']) {
      const d = deps({}, { X0: {} }, platform);
      expect(chooseLinuxDisplay(d)).toBeNull();
      expect(d.env.DISPLAY).toBeUndefined();
      expect(lacksDisplay(d)).toBe(false);
    }
  });
});

describe('lacksDisplay', () => {
  it('is true only on Linux with neither display variable', () => {
    expect(lacksDisplay(deps({}, {}))).toBe(true);
    expect(lacksDisplay(deps({ DISPLAY: ':0' }, {}))).toBe(false);
    expect(lacksDisplay(deps({ WAYLAND_DISPLAY: 'w' }, {}))).toBe(false);
  });
  it('has a message that names the fix', () => {
    expect(NO_DISPLAY_MESSAGE).toContain('set DISPLAY');
  });
});
