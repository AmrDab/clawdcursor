import { describe, expect, it } from 'vitest';
import { browserArgs, fitWindow, parseScreenSize } from '../lib/browser';
import { A11Y_ENABLE_COMMAND, a11yIsEnabled, parseIsEnabled, webTasksBlocked } from '../lib/linux-preflight';
import { openFixture } from '../lib/live-fixtures';
import type { TaskSpec } from '../lib/types';

describe('the fixture browser fits the primary display', () => {
  it('keeps 1000x900 at 80,60 when it fits, and when the screen size is unknown', () => {
    expect(fitWindow({ width: 1920, height: 1080 })).toEqual({ size: [1000, 900], pos: [80, 60] });
    expect(fitWindow(null)).toEqual({ size: [1000, 900], pos: [80, 60] });
  });

  it('shrinks to fit a 1600x900 screen with a margin, wholly on the display', () => {
    const { size, pos } = fitWindow({ width: 1600, height: 900 });
    expect(size[0]).toBe(1000);
    expect(size[1]).toBeLessThan(900);
    expect(pos[0] + size[0]).toBeLessThanOrEqual(1600);
    expect(pos[1] + size[1]).toBeLessThanOrEqual(900);
    expect(pos[1] + size[1]).toBeLessThan(900);   // a margin, not flush with the edge
  });

  it('shrinks the width too on a narrow screen', () => {
    const { size, pos } = fitWindow({ width: 800, height: 600 });
    expect(pos[0] + size[0]).toBeLessThan(800);
    expect(pos[1] + size[1]).toBeLessThan(600);
    expect(size[0]).toBeGreaterThan(0);
  });

  it('reads the primary display from xrandr, else the first connected one', () => {
    expect(parseScreenSize('Screen 0: minimum 1 x 1\nVGA-1 connected 1024x768+0+0\nHDMI-1 connected primary 1600x900+1024+0 (normal)')).toEqual({ width: 1600, height: 900 });
    expect(parseScreenSize('VGA-1 disconnected\nDP-1 connected 1280x720+0+0')).toEqual({ width: 1280, height: 720 });
    expect(parseScreenSize('nothing here')).toBeNull();
  });

  it('browserArgs takes the size and position it is given', () => {
    const a = browserArgs({ kind: 'chrome', profileDir: '/tmp/p', url: 'http://127.0.0.1:1/f', pos: [40, 40], size: [1000, 820] });
    expect(a).toContain('--window-size=1000,820');
    expect(a).toContain('--window-position=40,40');
    expect(browserArgs({ kind: 'chrome', profileDir: '/tmp/p', url: 'u' })).toContain('--window-size=1000,900');
  });
});

describe('the Linux web accessibility preflight', () => {
  it('reads IsEnabled from the output of gdbus, busctl and dbus-send', () => {
    expect(parseIsEnabled('(<true>,)')).toBe(true);
    expect(parseIsEnabled('(<false>,)')).toBe(false);
    expect(parseIsEnabled('b true')).toBe(true);
    expect(parseIsEnabled('b false')).toBe(false);
    expect(parseIsEnabled('method return time=1 sender=:1.5 -> destination=:1.9 serial=3 reply_serial=2\n   variant       boolean true')).toBe(true);
    expect(parseIsEnabled('Error: no such name')).toBeNull();
  });

  it('tries gdbus, then busctl, then dbus-send, and takes the first answer', async () => {
    const calls: string[] = [];
    const run = async (cmd: string) => { calls.push(cmd); return cmd === 'busctl' ? 'b true' : null; };
    expect(await a11yIsEnabled(run)).toBe(true);
    expect(calls).toEqual(['gdbus', 'busctl']);
    expect(await a11yIsEnabled(async () => null)).toBeNull();
  });

  it('blocks the web tasks when it is off or unreadable, with the command that turns it on; never off Linux', async () => {
    expect(await webTasksBlocked('win32', async () => 'b false')).toBeNull();
    expect(await webTasksBlocked('linux', async () => 'b true')).toBeNull();
    const off = await webTasksBlocked('linux', async () => 'b false');
    expect(off).toContain('IsEnabled is false');
    expect(off).toContain(A11Y_ENABLE_COMMAND);
    const unknown = await webTasksBlocked('linux', async () => null);
    expect(unknown).toContain('could not be read');
    expect(unknown).toContain(A11Y_ENABLE_COMMAND);
  });

  it('a web task is skipped with that reason, without opening a browser', async () => {
    const task = { fixture: { kind: 'web', page: 'form' } } as unknown as TaskSpec;
    const ctx = { webBlocked: 'why', browser: null } as unknown as Parameters<typeof openFixture>[1];
    expect(await openFixture(task, ctx)).toEqual({ skip: 'why' });
  });
});
