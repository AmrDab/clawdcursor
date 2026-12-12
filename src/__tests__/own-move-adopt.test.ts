/**
 * #519: for 5 s after an agent input that could open a window, a window in front is not taken as the agent's own
 * unless it is: a window that is NEW (no idle reading, Linux), or one with no user input since the agent's (an idle
 * reading, Windows/macOS). A window of another app that was already open, or that the user clicked into, is refused.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { __setForegroundReaderForTests, __setControlDirForTests, __setIdleReaderForTests, __setWindowsReaderForTests } from '../core/control';
import { guardInputMethods, _resetHeldKeys } from '../platform/pointer-guard';

vi.mock('../core/banner', () => ({
  controlBanner: { overlayPids: () => [], showPaused: vi.fn(), showRunning: vi.fn(), canShow: () => true, whenCanShow: async () => true, touch: vi.fn() },
}));

type Win = { processId: number; processName: string; handle: number };
const EDITOR: Win = { processId: 100, processName: 'mousepad', handle: 1 };
const TERMINAL: Win = { processId: 200, processName: 'xfce4-terminal', handle: 2 };
const DIALOG: Win = { processId: 300, processName: 'save-dialog', handle: 3 };

let fg: Win;
let listed: Win[];
let reads: number;
function desktop() {
  const sent: string[] = [];
  return guardInputMethods({
    sent,
    async mouseClick(x: number, y: number) { sent.push(`click ${x},${y}`); },
    async keyPress(k: string) { sent.push(`key ${k}`); },
    async focusWindow(_q: unknown) { return true; },
  });
}
const refused = (p: Promise<unknown>) => p.then(() => 'sent', (e: Error) => e.message);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  __setControlDirForTests(null);
  fg = EDITOR;
  listed = [EDITOR, TERMINAL];
  reads = 0;
  __setForegroundReaderForTests(async () => fg);
  __setWindowsReaderForTests(async () => { reads++; return listed; });
});
afterEach(() => { vi.useRealTimers(); _resetHeldKeys(); __setIdleReaderForTests(null); });

describe('own-move window, no idle reading (Linux)', () => {
  it('a window of another app that was already open is refused', async () => {
    const d = desktop();
    await d.keyPress('a');
    await d.mouseClick(1, 1);
    fg = TERMINAL;                                  // the user clicked into their terminal
    vi.advanceTimersByTime(2_000);
    expect(await refused(d.keyPress('ctrl+s'))).toMatch(/foreground changed/);
    expect(d.sent).toEqual(['key a', 'click 1,1']);
  });

  it('a window that was not there before the click is adopted', async () => {
    const d = desktop();
    await d.keyPress('a');
    await d.mouseClick(1, 1);
    listed = [EDITOR, TERMINAL, DIALOG];
    fg = DIALOG;                                    // the click opened a dialog
    vi.advanceTimersByTime(500);
    expect(await refused(d.keyPress('Return'))).toBe('sent');
    expect(d.sent).toEqual(['key a', 'click 1,1', 'key Return']);
  });

  it('after the agent focused its window, a window of another app that was already open is refused', async () => {
    const d = desktop();
    await d.focusWindow({ processId: EDITOR.processId });
    await d.keyPress('a');
    fg = TERMINAL;                                  // the user clicked into their terminal within 5 s of the focus
    vi.advanceTimersByTime(2_000);
    expect(await refused(d.keyPress('ctrl+s'))).toMatch(/foreground changed/);
    expect(d.sent).toEqual(['key a']);
  });

  it('reads the window list only for an input that moves focus', async () => {
    const d = desktop();
    await d.keyPress('a');
    expect(reads).toBe(0);
    await d.mouseClick(1, 1);
    expect(reads).toBe(1);
  });
});

describe('own-move window, with an idle reading (Windows, macOS)', () => {
  let tick: number;
  let idleMs: number;
  beforeEach(() => {
    tick = 1000; idleMs = 5000;
    __setIdleReaderForTests(async () => ({ tick, idleMs }));
  });

  it('input from the user since the agent\'s click: the other app\'s window is refused', async () => {
    const d = desktop();
    await d.keyPress('a');
    await d.mouseClick(1, 1);
    fg = TERMINAL;
    vi.advanceTimersByTime(2_000);
    tick = 3000; idleMs = 1500;                     // the user clicked, then paused past the user-active gate
    expect(await refused(d.keyPress('ctrl+s'))).toMatch(/foreground changed/);
  });

  it('no input from the user since the agent\'s click: the new window is adopted', async () => {
    const d = desktop();
    await d.keyPress('a');
    await d.mouseClick(1, 1);
    fg = DIALOG;
    vi.advanceTimersByTime(500);
    expect(await refused(d.keyPress('Return'))).toBe('sent');
  });

  it('reads no window list', async () => {
    const d = desktop();
    await d.mouseClick(1, 1);
    expect(reads).toBe(0);
  });
});
