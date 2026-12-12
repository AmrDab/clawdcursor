/**
 * #522: a host that starts the server without DISPLAY (the MCP SDK's default env) used to kill it on the first screen
 * call. The display is chosen from the X sockets at start, or the screen tools say what to set. No real X here.
 */
import { describe, it, expect } from 'vitest';
import { chooseLinuxDisplay, lacksDisplay, NO_DISPLAY_MESSAGE } from '../platform/x-display';

const deps = (env: Record<string, string>, sockets: string[] | Error, platform = 'linux') => ({
  env: env as Record<string, string | undefined>,
  platform,
  listSockets: () => { if (sockets instanceof Error) throw sockets; return sockets; },
});

describe('chooseLinuxDisplay', () => {
  it('uses X0 when it exists', () => {
    const d = deps({ HOME: '/h' }, ['X1', 'X0']);
    expect(chooseLinuxDisplay(d)).toBe(':0');
    expect(d.env.DISPLAY).toBe(':0');
  });
  it('takes the lowest-numbered socket when X0 is absent', () => {
    const d = deps({}, ['X10', 'X2', 'X1']);
    expect(chooseLinuxDisplay(d)).toBe(':1');
    expect(d.env.DISPLAY).toBe(':1');
  });
  it('ignores entries that are not X sockets', () => {
    const d = deps({}, ['.ICE-unix', 'X3-lock', 'X3']);
    expect(chooseLinuxDisplay(d)).toBe(':3');
  });
  it('leaves DISPLAY unset when there is no socket or the directory is missing', () => {
    const a = deps({}, []);
    expect(chooseLinuxDisplay(a)).toBeNull();
    expect(a.env.DISPLAY).toBeUndefined();
    expect(chooseLinuxDisplay(deps({}, new Error('ENOENT')))).toBeNull();
  });
  it('changes nothing when DISPLAY or WAYLAND_DISPLAY is set', () => {
    const a = deps({ DISPLAY: ':5' }, ['X0']);
    expect(chooseLinuxDisplay(a)).toBeNull();
    expect(a.env.DISPLAY).toBe(':5');
    const b = deps({ WAYLAND_DISPLAY: 'wayland-0' }, ['X0']);
    expect(chooseLinuxDisplay(b)).toBeNull();
    expect(b.env.DISPLAY).toBeUndefined();
  });
  it('changes nothing on Windows or macOS', () => {
    for (const platform of ['win32', 'darwin']) {
      const d = deps({}, ['X0'], platform);
      expect(chooseLinuxDisplay(d)).toBeNull();
      expect(d.env.DISPLAY).toBeUndefined();
      expect(lacksDisplay(d)).toBe(false);
    }
  });
});

describe('lacksDisplay', () => {
  it('is true only on Linux with neither display variable', () => {
    expect(lacksDisplay(deps({}, []))).toBe(true);
    expect(lacksDisplay(deps({ DISPLAY: ':0' }, []))).toBe(false);
    expect(lacksDisplay(deps({ WAYLAND_DISPLAY: 'w' }, []))).toBe(false);
  });
  it('has a message that names the fix', () => {
    expect(NO_DISPLAY_MESSAGE).toContain('set DISPLAY');
  });
});
