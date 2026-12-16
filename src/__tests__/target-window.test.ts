/**
 * The agent's window is bound by HANDLE: a second window of the same app that only shares its name ("Untitled - Paint" x 4, one
 * process) is not the window the agent opened. Input with a sibling in front puts the target back, or is refused naming both
 * windows; with no target it behaves as before; a dialog the app opened itself (owned, another class) is the app working.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  __setForegroundReaderForTests, __setWindowsReaderForTests, __setRestoreForegroundForTests, __targetAnywhereForTests, __setControlDirForTests,
} from '../core/control';
import { getTarget, resetTarget } from '../core/target-window';
import { guardInputMethods } from '../platform/pointer-guard';

vi.mock('../core/banner', () => ({
  controlBanner: { overlayPids: () => [], showPaused: vi.fn(), showRunning: vi.fn(), canShow: () => true, whenCanShow: async () => true, touch: vi.fn() },
}));

type Win = { processId: number; processName: string; handle: number; title: string; className?: string; owned?: boolean };
const paint = (handle: number, extra: Partial<Win> = {}): Win => ({ processId: 18960, processName: 'mspaint', handle, title: 'Untitled - Paint', className: 'MSPaintApp', ...extra });
const NEW = paint(0x300);          // the one open_app started
const OLD = paint(0x100);          // left by an earlier run: same app, same title
const DIALOG = paint(0x400, { title: 'Save as', owned: true, className: '#32770' });

let fg: Win;
let open: Win[];
let restored: number[];
let restoreWorks: boolean;

function desktop() {
  const sent: string[] = [];
  return guardInputMethods({
    sent,
    async keyPress(k: string) { sent.push(`key ${k}`); },
    async mouseClick(x: number, y: number) { sent.push(`click ${x},${y}`); },
    async focusWindow(q: { handle?: number }) { const w = open.find(o => o.handle === q.handle) ?? fg; fg = w; return true; },
    async launchApp(): Promise<{ pid: number; title: string; handle: number }> { return { pid: 18960, title: 'Untitled - Paint', handle: 0x300 }; },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  __setControlDirForTests(null);
  __targetAnywhereForTests(true);
  open = [NEW, OLD]; fg = NEW; restored = []; restoreWorks = true;
  __setForegroundReaderForTests(async () => fg);
  __setWindowsReaderForTests(async () => open);
  __setRestoreForegroundForTests(async h => { restored.push(h); if (!restoreWorks) return false; fg = open.find(o => o.handle === h) ?? fg; return true; });
});
afterEach(() => { vi.useRealTimers(); __targetAnywhereForTests(false); __setRestoreForegroundForTests(null); resetTarget(); });

describe('open_app / focus bind the window by handle', () => {
  it('a launch binds the window it found, even if another window of the app arrives in front', async () => {
    const d = desktop();
    fg = OLD;                                  // the foreground lock put a look-alike in front
    await d.launchApp();
    expect(getTarget()).toMatchObject({ handle: 0x300, processId: 18960 });
  });

  it('a focus binds the window that came to the front for it', async () => {
    const d = desktop();
    await d.focusWindow({ handle: 0x100 });
    expect(getTarget()?.handle).toBe(0x100);
  });
});

describe('input with a same-app sibling in front', () => {
  it('puts the target back in front first, then sends', async () => {
    const d = desktop();
    await d.launchApp();
    fg = OLD;                                  // strokes would have gone into the left-over window
    await d.mouseClick(10, 20);
    expect(restored).toEqual([0x300]);
    expect(d.sent).toEqual(['click 10,20']);
    expect(fg.handle).toBe(0x300);
  });

  it('refuses when the target is gone, naming both windows by title, pid and handle', async () => {
    const d = desktop();
    await d.launchApp();
    open = [OLD];                              // the target was closed
    fg = OLD;
    const err = await d.keyPress('a').then(() => null, e => e as Error);
    expect(err?.message).toMatch(/^foreground changed: /);
    expect(err?.message).toContain('window 768');       // 0x300: the target
    expect(err?.message).toContain('window 256');       // 0x100: the one in front
    expect(err?.message).toContain('pid 18960');
    expect(err?.message).toContain('is gone');
    expect(d.sent).toEqual([]);
    expect(restored).toEqual([]);
  });

  it('refuses when the target exists but cannot be brought back', async () => {
    const d = desktop();
    await d.launchApp();
    fg = OLD; restoreWorks = false;
    await expect(d.keyPress('a')).rejects.toThrow(/could not be brought back/);
    expect(d.sent).toEqual([]);
  });

  it('lets the app\'s own dialog through (owned window, another class): that is the app working', async () => {
    const d = desktop();
    await d.launchApp();
    fg = DIALOG; open = [NEW, OLD, DIALOG];
    await d.keyPress('a');
    expect(d.sent).toEqual(['key a']);
    expect(restored).toEqual([]);
  });

  it('input in the target itself is untouched', async () => {
    const d = desktop();
    await d.launchApp();
    await d.keyPress('a');
    expect(d.sent).toEqual(['key a']);
    expect(restored).toEqual([]);
  });
});

describe('no target', () => {
  it('behaves as before: a second window of the same app is "the same app" and the input goes there', async () => {
    const d = desktop();
    __setForegroundReaderForTests(async () => fg);
    await d.keyPress('a');                     // binds the lease to NEW, no launch, no focus: no target
    expect(getTarget()).toBeUndefined();
    fg = OLD;
    await d.keyPress('b');
    expect(d.sent).toEqual(['key a', 'key b']);
    expect(restored).toEqual([]);
  });
});

import { pickAmongSameTitle } from '../platform/window-match';
describe('pickAmongSameTitle — which of several same-titled windows a focus means', () => {
  const w = (handle: number | string) => ({ ...paint(0), handle, bounds: { x: 0, y: 0, width: 1, height: 1 }, isMinimized: false });
  const four = [w(0x200), w(0x100), w(0x300), w(0x150)];
  it('the target first', () => expect(pickAmongSameTitle(four, { handle: 0x100 }, [0x300])).toMatchObject({ win: { handle: 0x100 }, why: 'the window you are working in' }));
  it('else the one the agent opened most recently', () => expect(pickAmongSameTitle(four, undefined, [0x150, 0x200])).toMatchObject({ win: { handle: 0x200 }, why: 'the one you opened most recently' }));
  it('else the newest handle', () => expect(pickAmongSameTitle(four, undefined, [])).toMatchObject({ win: { handle: 0x300 }, why: 'the newest by window handle' }));
  it('handles that are not numbers: the first listed', () => expect(pickAmongSameTitle([w('a'), w('b')], undefined, []).win.handle).toBe('a'));
});
