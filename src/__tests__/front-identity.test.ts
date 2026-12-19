/** The per-input checks read who is in front by Win32 only (get-foreground-id); the UIA read stays for callers that use bounds. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@nut-tree-fork/nut-js', () => ({
  mouse: { config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn() },
  keyboard: { config: {}, type: vi.fn() }, screen: { grab: vi.fn() }, Button: { LEFT: 0 },
  Key: new Proxy({}, { get: (_t, p) => p }),
  Point: class { constructor(public x: number, public y: number) {} }, Region: class {},
}));
vi.mock('sharp', () => ({ default: vi.fn() }));
const runCalls: Array<Record<string, any>> = [];
let reply: Record<string, any> = {};
vi.mock('../platform/ps-runner', () => ({ psRunner: { run: (p: Record<string, any>) => { runCalls.push(p); return Promise.resolve(reply); }, start: vi.fn(), stop: vi.fn() } }));
const plat = { getActiveWindow: vi.fn(), getForegroundIdentity: vi.fn() };
vi.mock('../platform', () => ({ getPlatform: async () => plat }));

import fs from 'fs';
import path from 'path';
import { WindowsAdapter } from '../platform/windows';
import { readFront } from '../platform/front-read';
import { effectLine } from '../core/effect';

const win = (o: Record<string, unknown> = {}) => ({ title: 'Untitled - Paint', processName: 'mspaint', processId: 7, handle: 99, bounds: { x: 0, y: 0, width: 0, height: 0 }, isMinimized: false, ...o });

describe('readFront', () => {
  beforeEach(() => { plat.getActiveWindow.mockReset(); plat.getForegroundIdentity.mockReset(); });
  it('uses the identity read and never the UIA one when it answers', async () => {
    plat.getForegroundIdentity.mockResolvedValue(win());
    expect((await readFront(plat as any))?.processId).toBe(7);
    expect(plat.getActiveWindow).not.toHaveBeenCalled();
  });
  it('falls back to getActiveWindow when it answers nothing or is missing', async () => {
    plat.getForegroundIdentity.mockResolvedValue(null);
    plat.getActiveWindow.mockResolvedValue(win({ processId: 8 }));
    expect((await readFront(plat as any))?.processId).toBe(8);
    expect((await readFront({ getActiveWindow: plat.getActiveWindow } as any))?.processId).toBe(8);
  });
});

describe('the input guard reads the fast identity', () => {
  it('foregroundNow (the guard\'s read) asks getForegroundIdentity, not getActiveWindow', async () => {
    plat.getActiveWindow.mockReset(); plat.getForegroundIdentity.mockReset();
    plat.getForegroundIdentity.mockResolvedValue(win({ className: 'MSPaintApp', shell: false, owned: false }));
    const { foregroundNow, __setForegroundReaderForTests, __platformForegroundForTests } = await import('../core/control');
    __setForegroundReaderForTests(__platformForegroundForTests);
    const f = await foregroundNow();
    expect(f).toMatchObject({ processId: 7, processName: 'mspaint', handle: 99, className: 'MSPaintApp', title: 'Untitled - Paint' });
    expect(plat.getActiveWindow).not.toHaveBeenCalled();
  });
});

describe('WindowsAdapter.getForegroundIdentity', () => {
  it('sends get-foreground-id and carries every field the guard and the effect line use', async () => {
    runCalls.length = 0;
    reply = { success: true, handle: 99, processId: 7, processName: 'mspaint', appName: 'Paint', title: 'Untitled - Paint', className: 'MSPaintApp', shell: true, owned: true };
    const w = await new WindowsAdapter().getForegroundIdentity();
    expect(runCalls.map(c => c.cmd)).toEqual(['get-foreground-id']);
    expect(w).toMatchObject({ handle: 99, processId: 7, processName: 'mspaint', appName: 'Paint', title: 'Untitled - Paint', className: 'MSPaintApp', shell: true, owned: true });
    // what effectLine reads (handle, pid, title, app) is all there
    expect(effectLine(w as any, { ...(w as any), title: 'Other' })).toMatch(/Other/);
  });
  it('answers null for a bridge error', async () => {
    reply = { success: false };
    expect(await new WindowsAdapter().getForegroundIdentity()).toBeNull();
  });
});

describe('the bridge command is registered and uses no UIA', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'ps-bridge.ps1'), 'utf8');
  it('dispatches get-foreground-id', () => expect(src).toMatch(/"get-foreground-id"\s*\{ Cmd-GetForegroundId \}/));
  it('Cmd-GetForegroundId does not touch UIA', () => {
    const body = /function Cmd-GetForegroundId \{[\s\S]*?\r?\n\}\r?\n/.exec(src)![0];
    expect(body).not.toMatch(/AutomationElement|System\.Windows\.Automation/);
  });
});
