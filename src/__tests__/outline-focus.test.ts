/**
 * The outline follows the window the agent works in after its own `window focus` and `open_app` too, not only after an act
 * (1.6.0). macOS eval 2026-11-10: after `window open_app Calculator` or `window focus "RC1527 Test"` the outline stayed on
 * the previous app (hidden behind the new one) until the next act, so every read that followed the switch (read_tree,
 * screenshot, copy_all_text) ran with the pill showing and no outline.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import type { ChildProcess } from 'child_process';
import { controlBanner } from '../core/banner';
import { __setForegroundReaderForTests, __setIdleReaderForTests, workingWindow, workingIn } from '../core/control';
import { guardInputMethods } from '../platform/pointer-guard';

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stdin = new PassThrough();
  written: string[] = [];
  constructor() { super(); this.stdin.on('data', d => this.written.push(...String(d).split('\n').filter(Boolean))); }
  kill(): boolean { this.emit('exit', 0); return true; }
}

type Win = { processId: number; processName: string; title?: string; handle?: number; shell?: boolean };
const EDGE: Win = { processId: 100, processName: 'msedge', title: 'Inbox - Edge', handle: 0x5a0 };
const TEST: Win = { processId: 300, processName: 'firefox', title: 'RC1527 Test - Firefox', handle: 0x7b2 };
const CALC: Win = { processId: 400, processName: 'Calculator', title: 'Calculator', handle: 0x9c4 };

let fg: Win | null;
let outlines: FakeChild[];

/** `onFocus` / `onOpen`: what the OS does when asked; their answer is the adapter's. */
function fakeDesktop(o: { onFocus?: () => boolean; onOpen?: () => { pid?: number; title?: string } } = {}) {
  const sent: string[] = [];
  return guardInputMethods({
    sent,
    async keyPress(combo: string) { sent.push(`key ${combo}`); },
    async invokeElement(q: { name: string; action?: string; processId?: number }) { sent.push(`${q.action ?? 'click'} ${q.name}`); return { success: true }; },
    async getUiTree() { return []; },
    async focusWindow(_q: { title?: string; processName?: string; processId?: number }) { return o.onFocus ? o.onFocus() : true; },
    async launchApp(_name: string) { return o.onOpen ? o.onOpen() : {}; },
  });
}

beforeEach(() => {
  outlines = [];
  controlBanner.__resetForTests();
  controlBanner.__setPlatformEnabledForTests(true);
  controlBanner.__setSpawnerForTests(() => new FakeChild() as unknown as ChildProcess);
  controlBanner.__setOutlineSpawnerForTests(() => {
    const c = new FakeChild();
    outlines.push(c);
    return c as unknown as ChildProcess;
  });
  fg = EDGE;
  __setForegroundReaderForTests(async () => fg);
  controlBanner.pin();
});
afterEach(() => {
  controlBanner.__resetForTests();
});

describe('the outline follows the agent\'s own focus and launches', () => {
  it('window focus by title: the outline goes to that window, with no act', async () => {
    const d = fakeDesktop({ onFocus: () => { fg = TEST; return true; } });
    await d.keyPress('a');
    expect(outlines[0].written).toEqual(['TARGET 1440 100']);
    await d.focusWindow({ title: 'RC1527 Test' });
    expect(workingWindow()).toEqual({ processId: 300, handle: 0x7b2 });
    expect(workingIn()?.processName).toBe('firefox');
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 1970 300']);
    expect(d.sent).toEqual(['key a']);
  });

  it('a focus that takes a moment to come up (macOS activation): the outline goes there once it is in front', async () => {
    const d = fakeDesktop({ onFocus: () => { setTimeout(() => { fg = TEST; }, 150); return true; } });
    await d.keyPress('a');
    await d.focusWindow({ title: 'RC1527 Test' });
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 1970 300']);
  });

  it('open_app: the outline goes to the launched window, by its pid or title', async () => {
    const d = fakeDesktop({ onOpen: () => { fg = CALC; return { pid: 400, title: 'Calculator' }; } });
    await d.keyPress('a');
    await d.launchApp('Calculator');
    expect(workingWindow()).toEqual({ processId: 400, handle: 0x9c4 });
    expect(workingIn()?.processName).toBe('Calculator');
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 2500 400']);
  });

  it('open_app that reports no window: the outline goes to a window of the app it launched, and to no other', async () => {
    const d = fakeDesktop({ onOpen: () => { fg = CALC; return {}; } });
    await d.keyPress('a');
    await d.launchApp('Calculator');
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 2500 400']);
    // Another app in front after the launch is not the one the agent opened: no window, so no outline.
    fg = EDGE;
    await fakeDesktop().launchApp('Calculator');
    expect(workingWindow()).toBeUndefined();
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 2500 400', 'TARGET']);
  });

  it('a read after a switch does not move it, whatever is in front by then', async () => {
    const d = fakeDesktop({ onFocus: () => { fg = TEST; return true; } });
    await d.keyPress('a');
    await d.focusWindow({ title: 'RC1527 Test' });
    await d.getUiTree();
    await d.invokeElement({ name: 'Total', action: 'get-value' });
    fg = EDGE;  // the user brought another window up: a read does not follow it
    await d.getUiTree();
    await d.invokeElement({ name: 'Total', action: 'get-value' });
    expect(workingWindow()).toEqual({ processId: 300, handle: 0x7b2 });
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 1970 300']);
  });

  it('a failed focus does not move it', async () => {
    const d = fakeDesktop({ onFocus: () => { fg = TEST; return false; } });
    await d.keyPress('a');
    await d.focusWindow({ title: 'RC1527 Test' });
    expect(workingWindow()).toEqual({ processId: 100, handle: 0x5a0 });
    expect(outlines[0].written).toEqual(['TARGET 1440 100']);
  });

  it('a focus that reports success but never comes to the front does not move it, and the next input is still refused', async () => {
    const d = fakeDesktop();  // the foreground stays Edge
    await d.keyPress('a');
    await d.focusWindow({ title: 'RC1527 Test' });
    expect(workingWindow()).toEqual({ processId: 100, handle: 0x5a0 });
    expect(outlines[0].written).toEqual(['TARGET 1440 100']);
    await expect(d.keyPress('b')).rejects.toThrow(/foreground changed: you focused "RC1527 Test", but "msedge" \(pid 100\) is in front/);
    expect(d.sent).toEqual(['key a']);
  });

  it('the lease is unchanged: input after the focus binds to the focused window, and a later switch by the user is refused', async () => {
    const d = fakeDesktop({ onFocus: () => { fg = TEST; return true; } });
    await d.keyPress('a');
    await d.focusWindow({ title: 'RC1527 Test' });
    fg = EDGE;  // the user switched back before the agent's next input
    await expect(d.keyPress('b')).rejects.toThrow(/foreground changed: you focused "RC1527 Test", but "msedge" \(pid 100\) is in front/);
    fg = TEST;
    await d.keyPress('c');
    expect(d.sent).toEqual(['key a', 'key c']);
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 1970 300']);
  });
});

describe('a dialog the agents own act opened', () => {
  const OPEN_DIALOG: Win = { processId: 100, processName: 'msedge', title: 'Open', handle: 0x6c1 };
  const OTHER: Win = { processId: 500, processName: 'notepad', title: 'Untitled', handle: 0x8d3 };

  it('a window of the same app in front after the agent opened its window is not refused, and becomes the working window', async () => {
    const d = fakeDesktop({ onOpen: () => ({ title: 'Inbox - Edge' }) });
    await d.launchApp('Edge');                 // pending: the Edge window, which is in front
    fg = OPEN_DIALOG;                          // "Attach files" opened Edge's Open box before the next input
    await d.keyPress('a');
    expect(d.sent).toEqual(['key a']);
    expect(workingWindow()).toEqual({ processId: 100, handle: 0x6c1 });
  });

  it('another app in front is still refused', async () => {
    const d = fakeDesktop({ onOpen: () => ({ title: 'Inbox - Edge' }) });
    await d.launchApp('Edge');
    fg = OTHER;
    await expect(d.keyPress('a')).rejects.toThrow(/foreground changed: you opened "Inbox - Edge", but "notepad" \(pid 500\) is in front/);
    expect(d.sent).toEqual([]);
  });

  it('a focus that never came to the front is still refused, even with the same app in front', async () => {
    const d = fakeDesktop();
    await d.keyPress('a');
    await d.focusWindow({ title: 'RC1527 Test' });
    fg = OPEN_DIALOG;
    await expect(d.keyPress('b')).rejects.toThrow(/foreground changed: you focused "RC1527 Test"/);
  });
});

describe('a window of the same app the agent was working in, in another process (Edge draws its Open dialog in one)', () => {
  const EDGE_OPEN: Win = { processId: 200, processName: 'msedge', title: 'Open', handle: 0x6c2 };
  const OTHER: Win = { processId: 500, processName: 'notepad', title: 'Untitled', handle: 0x8d3 };
  let tick: number;
  beforeEach(() => { tick = 1000; __setIdleReaderForTests(async () => ({ tick, idleMs: 5000 })); });
  afterEach(() => __setIdleReaderForTests(null));

  it('with no input from the user since the agent\'s: not refused, and it becomes the working window', async () => {
    const d = fakeDesktop();
    await d.keyPress('ctrl+o');   // in Edge: its Open dialog comes up, drawn by another Edge process
    fg = EDGE_OPEN;
    await d.keyPress('a');
    expect(d.sent).toEqual(['key ctrl+o', 'key a']);
    expect(workingWindow()).toEqual({ processId: 200, handle: 0x6c2 });
  });

  it('after input from the user it is refused: they may have switched to it', async () => {
    const d = fakeDesktop();
    await d.keyPress('ctrl+o');
    tick = 2000;                  // the user clicked or typed since (and is idle again)
    fg = EDGE_OPEN;
    await expect(d.keyPress('a')).rejects.toThrow(/foreground changed: you were working in "msedge"/);
    expect(d.sent).toEqual(['key ctrl+o']);
  });

  it('another app in front is still refused', async () => {
    const d = fakeDesktop();
    await d.keyPress('ctrl+o');
    fg = OTHER;
    await expect(d.keyPress('a')).rejects.toThrow(/foreground changed: you were working in "msedge"/);
  });
});

// Live 2026-12-06 (Windows 11): after a click on the taskbar's chevron the tray overflow, a flyout of explorer, is in
// front. Every key and click that followed was refused, and window focus could not name the flyout.
describe('a desktop-shell flyout the agent opened (the tray overflow, Start)', () => {
  const TRAY: Win = { processId: 700, processName: 'explorer', title: 'System tray overflow window.', handle: 0x4157a, shell: true };
  const MENU: Win = { processId: 800, processName: 'ClippyAI', title: '', handle: 0x9e10 };
  let tick: number;
  beforeEach(() => { tick = 1000; __setIdleReaderForTests(async () => ({ tick, idleMs: 5000 })); });
  afterEach(() => __setIdleReaderForTests(null));

  it('with no input from the user since the agent\'s: input goes to the flyout, and on to the menu its icon opens', async () => {
    const d = fakeDesktop();
    await d.keyPress('a');        // in Edge; then the agent's click on the chevron opens the overflow
    fg = TRAY;
    await d.keyPress('Down');
    fg = MENU;                    // a right-click on an icon in it: the app's menu is in front
    await d.keyPress('Return');
    expect(d.sent).toEqual(['key a', 'key Down', 'key Return']);
    expect(workingWindow()).toEqual({ processId: 800, handle: 0x9e10 });
  });

  it('after input from the user it is refused: they may have opened it', async () => {
    const d = fakeDesktop();
    await d.keyPress('a');
    tick = 2000;
    fg = TRAY;
    await expect(d.keyPress('Down')).rejects.toThrow(/foreground changed: you were working in "msedge"/);
    expect(d.sent).toEqual(['key a']);
  });

  it('the agent focused it by title (window focus finds the window in front): bound, whoever touched what', async () => {
    const d = fakeDesktop();
    await d.keyPress('a');
    tick = 2000;
    fg = TRAY;
    await d.focusWindow({ title: 'System tray overflow' });
    await d.keyPress('Down');
    expect(d.sent).toEqual(['key a', 'key Down']);
  });
});
