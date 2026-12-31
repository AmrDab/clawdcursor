/**
 * Control banner (2026-06-12 feature): the on-screen "desktop control in
 * progress" indicator. Contract under test:
 *   - pin/unpin (autonomous task lifecycle) shows/hides exactly one child
 *   - touch (external MCP activity) shows + auto-hides after the idle window
 *   - touch while pinned never schedules a hide
 *   - BANNER_STOP on the child's stdout fires onStopRequested
 *   - disabled state spawns nothing
 *   - the window outline rides the same lifecycle as the pill and dies with it;
 *     it is told which window the agent works in, and draws nothing without one
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { controlBanner, cutWords, outlineFlags, glowFlags, glowColorFlags, outlineWindowNumber } from '../core/banner';
import { stopControl, __setControlDirForTests, __setForegroundReaderForTests, isHeld, releaseHold } from '../core/control';
import { guardInputMethods, setOwnUiPids, agentWaiting } from '../platform/pointer-guard';
import { withForegroundBurst } from '../platform/foreground-burst';
import type { ChildProcess } from 'child_process';
import { existsSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { execFileSync } from 'child_process';
import { powershellExe, psOpts } from '../platform/ps-spawn';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stdin = new PassThrough();
  written: string[] = [];
  killed = false;
  constructor() { super(); this.stdin.on('data', d => this.written.push(...String(d).split('\n').filter(Boolean))); }
  kill(): boolean {
    this.killed = true;
    this.emit('exit', 0);
    return true;
  }
}

let spawned: FakeChild[];      // pill processes
let outlines: FakeChild[];     // window-outline processes
let glows: FakeChild[];        // full-screen glow processes (foreground mode)

beforeEach(() => {
  vi.useFakeTimers();
  spawned = [];
  outlines = [];
  glows = [];
  controlBanner.__resetForTests();
  controlBanner.__setPlatformEnabledForTests(true);
  controlBanner.__setSpawnerForTests(() => {
    const c = new FakeChild();
    spawned.push(c);
    return c as unknown as ChildProcess;
  });
  controlBanner.__setOutlineSpawnerForTests(() => {
    const c = new FakeChild();
    outlines.push(c);
    return c as unknown as ChildProcess;
  });
  controlBanner.__setGlowSpawnerForTests(() => {
    const c = new FakeChild();
    glows.push(c);
    return c as unknown as ChildProcess;
  });
});

afterEach(() => {
  controlBanner.__resetForTests();
  vi.useRealTimers();
});

describe('controlBanner', () => {
  it('pin shows exactly one pill + one outline; repeated pins are idempotent; unpin kills both', () => {
    controlBanner.pin();
    controlBanner.pin();
    expect(spawned.length).toBe(1);
    expect(outlines.length).toBe(1);
    expect(controlBanner.isVisible()).toBe(true);
    controlBanner.unpin();
    expect(spawned[0].killed).toBe(true);
    expect(outlines[0].killed).toBe(true);
    expect(controlBanner.isVisible()).toBe(false);
  });

  it('touch shows and auto-hides after the idle window', () => {
    controlBanner.touch(30_000);
    expect(controlBanner.isVisible()).toBe(true);
    vi.advanceTimersByTime(29_000);
    expect(controlBanner.isVisible()).toBe(true);
    vi.advanceTimersByTime(1_001);
    expect(controlBanner.isVisible()).toBe(false);
    expect(spawned[0].killed).toBe(true);
  });

  describe('when the agent goes quiet, the pill says it stopped before it hides', () => {
    const STOPPED = 'ACTIVITY agent stopped · its message is in your chat';
    const lines = () => spawned[0].written.filter(l => l.startsWith('ACTIVITY '));

    it('after a tier-1+ act: the note for ~10 s (no glow, no outline), then the hide', () => {
      controlBanner.touch(undefined, true);
      vi.advanceTimersByTime(29_000);
      expect(lines()).not.toContain(STOPPED);
      vi.advanceTimersByTime(1_001);                              // the idle window is over
      expect(controlBanner.isVisible()).toBe(true);
      expect(lines().at(-1)).toBe(STOPPED);
      expect(outlines[0].killed).toBe(true);
      expect(glows.every(g => g.killed)).toBe(true);
      vi.advanceTimersByTime(9_000);
      expect(controlBanner.isVisible()).toBe(true);
      vi.advanceTimersByTime(1_001);
      expect(controlBanner.isVisible()).toBe(false);
      expect(spawned[0].killed).toBe(true);
    });

    it('without an act since the last hide: hides as before, no note', () => {
      controlBanner.touch(undefined, true);
      vi.advanceTimersByTime(41_000);                             // note, then hidden
      expect(controlBanner.isVisible()).toBe(false);
      controlBanner.touch();                                      // shown again by something that is not an act
      vi.advanceTimersByTime(30_001);
      expect(controlBanner.isVisible()).toBe(false);
      expect(spawned[1].written.filter(l => l.startsWith('ACTIVITY '))).not.toContain(STOPPED);
    });

    it('a call that comes during the note ends it, and the idle window starts again', () => {
      controlBanner.touch(undefined, true);
      vi.advanceTimersByTime(35_000);
      expect(lines().at(-1)).toBe(STOPPED);
      controlBanner.touch(undefined, true);
      expect(lines().at(-1)).toBe('ACTIVITY running in background');
      vi.advanceTimersByTime(20_000);                             // past the old note's end: still up
      expect(controlBanner.isVisible()).toBe(true);
      expect(lines().at(-1)).toBe('ACTIVITY running in background');
      vi.advanceTimersByTime(10_001);
      expect(lines().at(-1)).toBe(STOPPED);
    });

    it('a read-only call (hold only, no touch) during the note ends it and the idle window starts again', () => {
      controlBanner.touch(undefined, true);
      vi.advanceTimersByTime(35_000);
      expect(lines().at(-1)).toBe(STOPPED);
      const release = controlBanner.hold();
      release();
      expect(lines().at(-1)).toBe('ACTIVITY running in background');
      vi.advanceTimersByTime(25_000);                             // past the old note's end: still up
      expect(controlBanner.isVisible()).toBe(true);
      expect(lines().at(-1)).toBe('ACTIVITY running in background');
      vi.advanceTimersByTime(5_001);
      expect(lines().at(-1)).toBe(STOPPED);                       // quiet again: the note comes back
    });

    it('a read-only call does not show a hidden pill, and does not stretch the idle window of a running one', () => {
      controlBanner.hold()();
      expect(controlBanner.isVisible()).toBe(false);
      controlBanner.touch(30_000);
      vi.advanceTimersByTime(20_000);
      controlBanner.hold()();
      vi.advanceTimersByTime(10_001);
      expect(controlBanner.isVisible()).toBe(false);
    });

    it('never while a pause is pending', () => {
      controlBanner.touch(undefined, true);
      controlBanner.showPaused({ id: 1, message: 'Sign in', since: 0 }, () => {});
      vi.advanceTimersByTime(60_000);
      expect(controlBanner.isVisible()).toBe(true);               // the card stays up
      for (const c of spawned) expect(c.written).not.toContain(STOPPED);
    });

    it('a call in flight at the end of the note keeps the pill; its end ends the note', () => {
      controlBanner.touch(undefined, true);
      vi.advanceTimersByTime(30_001);
      const release = controlBanner.hold();
      vi.advanceTimersByTime(60_000);
      expect(controlBanner.isVisible()).toBe(true);
      release();
      expect(lines().at(-1)).toBe('ACTIVITY running in background');
    });
  });

  it('repeated touches keep resetting the idle window', () => {
    controlBanner.touch(30_000);
    vi.advanceTimersByTime(25_000);
    controlBanner.touch(30_000);          // activity continues
    vi.advanceTimersByTime(25_000);       // 50s total, but only 25s since last touch
    expect(controlBanner.isVisible()).toBe(true);
    vi.advanceTimersByTime(5_001);
    expect(controlBanner.isVisible()).toBe(false);
  });

  it('a call in flight keeps the pill up past the idle window; the countdown starts when it returns (#294)', () => {
    controlBanner.touch(30_000);
    const release = controlBanner.hold();   // a batch inside a 30 s wait
    vi.advanceTimersByTime(45_000);
    expect(controlBanner.isVisible()).toBe(true);
    release();
    vi.advanceTimersByTime(29_000);
    expect(controlBanner.isVisible()).toBe(true);
    vi.advanceTimersByTime(1_001);
    expect(controlBanner.isVisible()).toBe(false);
  });

  it('hold shows nothing by itself: a read-only call does not bring the pill up', () => {
    const release = controlBanner.hold();
    expect(controlBanner.isVisible()).toBe(false);
    release();
    expect(controlBanner.isVisible()).toBe(false);
  });

  it('after a stop, a touch or pin does not bring the pill back (#294)', () => {
    stopControl('pill');
    try {
      controlBanner.touch();
      controlBanner.pin();
      expect(controlBanner.isVisible()).toBe(false);
    } finally {
      __setControlDirForTests(null);
    }
  });

  it('touch while pinned never hides — the task lifecycle owns visibility', () => {
    controlBanner.pin();
    controlBanner.touch(1_000);
    vi.advanceTimersByTime(60_000);
    expect(controlBanner.isVisible()).toBe(true);
    controlBanner.unpin();
    expect(controlBanner.isVisible()).toBe(false);
  });

  it('BANNER_STOP from the child fires onStopRequested (the kill switch)', () => {
    const onStop = vi.fn();
    controlBanner.configure({ onStopRequested: onStop });
    controlBanner.pin();
    spawned[0].stdout.write('BANNER_STOP\n');
    // readline delivers on the next tick of the stream — flush microtasks.
    return new Promise<void>(resolve => {
      setImmediate(() => {
        expect(onStop).toHaveBeenCalledTimes(1);
        resolve();
      });
      vi.advanceTimersByTime(0);
    });
  });

  it('spawns nothing when disabled', () => {
    controlBanner.setEnabled(false);
    controlBanner.pin();
    controlBanner.touch();
    expect(spawned.length).toBe(0);
    expect(outlines.length).toBe(0);
    expect(controlBanner.isVisible()).toBe(false);
  });

  it('child exiting on its own clears visibility (no zombie handle)', () => {
    controlBanner.pin();
    spawned[0].emit('exit', 0);
    expect(controlBanner.isVisible()).toBe(false);
  });

  it('when the pill exits, the outline is torn down too (never desync)', () => {
    controlBanner.pin();
    expect(outlines.length).toBe(1);
    spawned[0].emit('exit', 0);          // pill dies on its own
    expect(outlines[0].killed).toBe(true);
  });

  it('on a non-Windows platform nothing spawns — pill OR outline (OS-safe no-op)', () => {
    controlBanner.__setPlatformEnabledForTests(false); // simulate macOS/Linux runtime
    controlBanner.pin();
    controlBanner.touch();
    expect(spawned.length).toBe(0);
    expect(outlines.length).toBe(0);
    expect(controlBanner.isVisible()).toBe(false);
  });
});

describe('the outline around the window the agent works in', () => {
  const live = () => outlines.filter(o => !o.killed);

  it('with no window known the outline is told nothing: it draws nothing, the pill alone shows control', () => {
    controlBanner.pin();
    expect(outlines[0].written).toEqual([]);
  });

  it('is told the working window, told again when it changes, and never the same window twice', () => {
    controlBanner.pin();
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    controlBanner.setWorkingWindow({ processId: 300, handle: 0x7b2 });
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 1970 300']);
  });

  it.runIf(process.platform === 'win32')('realtime: the frame goes when the request is done (the pill stays), and comes back with the next act', () => {
    controlBanner.pin();
    controlBanner.realtimeMic('working');
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    controlBanner.realtimeMic('transcribing');                       // the person speaks again: the work is not over
    controlBanner.realtimeMic('dormant');                            // done
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET', 'TARGET 1440 100']);
    expect(outlines.filter(o => !o.killed)).toHaveLength(1);         // the outline process and the pill are still up
  });

  it('is told when there is no window any more, so it hides', () => {
    controlBanner.pin();
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    controlBanner.setWorkingWindow(undefined);
    expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET']);
  });

  it('where no glow can be drawn (Linux) the pause is the blue outline; the running outline has no flags (#392)', () => {
    controlBanner.__setGlowSpawnerForTests(() => { throw new Error('no glow drawer here'); });   // Linux: the pause is an outline
    const modes: unknown[] = [];
    controlBanner.__setOutlineSpawnerForTests(mode => { modes.push(mode); const c = new FakeChild(); outlines.push(c); return c as unknown as ChildProcess; });
    controlBanner.pin();
    controlBanner.showPaused({ id: 1, message: 'Sign in', since: 0 }, () => {});
    expect(modes).toEqual([{ paused: undefined }, { paused: expect.objectContaining({ id: 1 }) }]);
    for (const os of ['win32', 'darwin', 'linux'] as const) expect(outlineFlags(false, os)).toEqual([]);
    expect(outlineFlags(true, 'win32')).toEqual(['-Color', '#3b82f6', '-Paused']);
    expect(outlineFlags(true, 'darwin')).toEqual(['--color', '#3b82f6', '--paused']);
    expect(outlineFlags(true, 'linux')).toEqual(['--color', '#3b82f6', '--paused']);
  });

  it('a window known only by its process (macOS) is sent with handle 0', () => {
    controlBanner.pin();
    controlBanner.setWorkingWindow({ processId: 100 });
    expect(outlines[0].written).toEqual(['TARGET 0 100']);
  });

  it('a new outline process (the paused form, Linux) starts on the window the agent was working in', () => {
    controlBanner.__setGlowSpawnerForTests(() => { throw new Error('no glow drawer here'); });   // Linux: the pause is an outline
    controlBanner.pin();
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    controlBanner.showPaused({ id: 1, message: 'Sign in', since: 0 }, () => {});
    expect(outlines[0].killed).toBe(true);
    expect(live()[0].written).toEqual(['TARGET 1440 100']);
  });

  it('a pause after the idle hide goes round the window the card names, not nothing (Linux)', async () => {
    controlBanner.__setGlowSpawnerForTests(() => { throw new Error('no glow drawer here'); });   // Linux: the pause is an outline
    // The idle hide forgets the outline's window; the card still names the app the agent last worked in (control.ts).
    __setForegroundReaderForTests(async () => ({ processId: 100, processName: 'msedge', title: 'Inbox - Edge', handle: 0x5a0 }));
    try {
      controlBanner.touch();
      await guardInputMethods({ async keyPress(_k: string) {} }).keyPress('a');
      vi.advanceTimersByTime(30_001);   // the idle hide
      expect(live()).toEqual([]);
      controlBanner.showPaused({ id: 1, message: 'Sign in', since: 0 }, () => {});
      expect(live()[0].written).toEqual(['TARGET 1440 100']);
    } finally {
      __setForegroundReaderForTests(null);
    }
  });

  it('the next session does not open on the last one\'s window', () => {
    controlBanner.pin();
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    controlBanner.unpin();
    controlBanner.pin();
    expect(live()[0].written).toEqual([]);
  });

  it('a capture step-aside (Linux) hides the outline as well as the pill; a click dodge leaves the click-through outline', async () => {
    vi.useRealTimers();
    controlBanner.pin();
    await controlBanner.dodge();
    expect(outlines[0].written).toEqual([]);
    await controlBanner.dodge(1500, true);
    expect(spawned[0].written).toEqual(['HIDE 1500', 'HIDE 1500']);
    expect(outlines[0].written).toEqual(['HIDE 1500']);
  });
});

describe('captures where the OS cannot keep the overlay out', () => {
  it('an outline that says OUTLINE_CAPTURABLE (Windows 10 before 2004) steps aside with the pill before a capture', async () => {
    vi.useRealTimers();
    controlBanner.pin();
    if (process.platform !== 'linux') {
      await controlBanner.beforeCapture();
      expect(outlines[0].written).toEqual([]);   // excluded by the OS: nothing to hide
    }
    outlines[0].stdout.write('OUTLINE_CAPTURABLE\n');
    await new Promise(r => setImmediate(r));
    await controlBanner.beforeCapture();
    expect(spawned[0].written).toEqual(['HIDE 1500']);
    expect(outlines[0].written).toEqual(['HIDE 1500']);
  });
});

// A host that hard-kills this process runs no exit hook: every drawer leaves when its stdin closes.
describe('no overlay outlives its parent', () => {
  const read = (...p: string[]) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', ...p), 'utf8');
  it('every drawer exits on stdin EOF, the pill included', () => {
    for (const ps of [read('banner.ps1'), read('window-outline.ps1')]) {
      expect(ps).toMatch(/while \(\(line = (?:stdin|Console\.In)\.ReadLine\(\)\) != null\) \{[\s\S]*?\n {16}\}\n {16}Environment\.Exit\(0\);/);
    }
    // macOS: a blocking read on its own thread (a readabilityHandler missed the EOF in a Mac run), exit even if terminate
    // is held up, and leave when orphaned while something else holds the pipe.
    const swift = read('mac', 'overlay.swift');
    expect(swift).not.toMatch(/standardInput\.readabilityHandler/);
    expect(swift).toMatch(/let n = read\(0, &buffer, buffer\.count\)\n\s+if n == 0 \{ break \}/);
    expect(swift).toMatch(/DispatchQueue\.main\.async \{ NSApp\.terminate\(nil\) \}\n\s+sleep\(3\)\n\s+exit\(0\)/);
    expect(swift).toMatch(/getppid\(\) == 1 \{ NSApp\.terminate\(nil\) \}/);
    expect(read('linux', 'overlay.py').match(/if not chunk:\n\s+Gtk\.main_quit\(\)/g)).toHaveLength(2);
  });
});

// Mac run 2026-11-15: with the Claude desktop app in front, a click into the pause card's box gave it no keyboard.
describe('the macOS pause card takes the keyboard for an answer', () => {
  const swift = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'mac', 'overlay.swift'), 'utf8');
  it('the panel opens allowKey for a press on the box before AppKit handles it, not only the first time', () => {
    // AppKit makes a clicked window key in NSWindow.sendEvent, before mouseDown; with canBecomeKey false then, that is dropped.
    const panel = swift.slice(swift.indexOf('final class PillPanel'), swift.indexOf('/// Set while the user types'));
    expect(panel).toMatch(/override func sendEvent\(_ event: NSEvent\)/);
    expect(panel).toMatch(/event\.type == \.leftMouseDown, !isKeyWindow,\s*let target = keyboardTarget\(at: event\.locationInWindow\)/);
    expect(panel).toMatch(/typingReply = true\s*\n\s*allowKey = true\s*\n\s*super\.sendEvent\(event\)/);
    expect(panel).toMatch(/if !isKeyWindow \{ takeKeyboard\(self, target\) \}/);
    // Only the box (or its field editor): a button press can be dragged off, and must not leave the card holding the keys.
    const target = panel.slice(panel.indexOf('func keyboardTarget('), panel.indexOf('override func sendEvent('));
    expect(target).toMatch(/v is ClickToTypeField \{ return v \}/);
    expect(target).not.toMatch(/FirstClickButton/);
    const field = swift.slice(swift.indexOf('final class ClickToTypeField'), swift.indexOf('func takeKeyboard('));
    expect(field).not.toMatch(/mouseDown/);
  });
  it('takeKeyboard is synchronous and asks for activation only when the panel is still not key; "Something else" goes the same way', () => {
    const take = swift.slice(swift.indexOf('func takeKeyboard('), swift.indexOf('final class PillView'));
    expect(take).not.toMatch(/DispatchQueue/);
    expect(take).toMatch(/if !panel\.isKeyWindow \{[\s\S]*NSApp\.activate\(\)[\s\S]*panel\.makeKeyAndOrderFront\(nil\)\s*\n\s*\}/);
    // A box being edited keeps its field editor (re-making it first responder selects the whole answer).
    expect(take).toMatch(/if \(field as\? NSControl\)\?\.currentEditor\(\) == nil \{ panel\.makeFirstResponder\(field\) \}/);
    // NSApp.activate() exists only in the macOS 14 SDK: older toolchains (macOS 12 is supported) get the old call.
    expect(take).toMatch(/#if compiler\(>=5\.9\)\s*\n\s*if #available\(macOS 14\.0, \*\) \{ NSApp\.activate\(\) \}[^\n]*\n\s*#else\s*\n\s*NSApp\.activate\(ignoringOtherApps: true\)\s*\n\s*#endif/);
    expect(swift.match(/NSApp\.activate\(\)/g)).toHaveLength(1);
    expect(swift).toMatch(/if on, let panel = pillPanel, let field = replyField \{\s*takeKeyboard\(panel, field\)/);
  });
  it('focus is handed back cooperatively, never to the other overlay process', () => {
    // yieldActivation(to:) is macOS 14 SDK: only inside the compiler check. A refused hand-back still steps down.
    const hand = swift.slice(swift.indexOf('func handBack('), swift.indexOf('func giveFocusBack('));
    expect(hand).toMatch(/#if compiler\(>=5\.9\)\s*\n\s*if #available\(macOS 14\.0, \*\) \{\s*\n\s*NSApp\.yieldActivation\(to: app\)\s*\n\s*if !app\.activate\(\) \{ NSApp\.deactivate\(\) \}[\s\S]*#endif\s*\n\s*NSApp\.deactivate\(\)\s*\n\s*app\.activate\(options: \[\]\)/);
    expect(swift.match(/NSApp\.yieldActivation\(/g)).toHaveLength(1);
    expect(swift).toMatch(/var previousApp: NSRunningApplication\? = NSWorkspace\.shared\.frontmostApplication\.flatMap \{ isOverlay\(\$0\) \? nil : \$0 \}/);
    expect(swift).toMatch(/executableURL[\s\S]*resolvingSymlinksInPath\(\) == theirs\.resolvingSymlinksInPath\(\)/);
    expect(swift).toMatch(/!isOverlay\(app\) \{\s*\n\s*previousApp = app/);
    expect(swift).toMatch(/!prev\.isTerminated, !isOverlay\(prev\) \{ handBack\(to: prev\) \}/);
    expect(swift).not.toMatch(/prev\.activate/);
    // Esc in "Something else" gives the keyboard back too: giveFocusBack() alone did nothing for a key, inactive panel.
    expect(swift).toMatch(/takeKeyboard\(panel, field\)\s*\} else \{\s*releaseKeyboard\(\)/);
  });
});

// Two modes (owner, 2026-11-17): background acts get the window frame alone; the full-screen glow is up only while the
// agent's input goes to the foreground (a guarded SendInput method, or an R2 burst), plus a short tail.
describe('the indicator has two modes', () => {
  const TAIL = 5_000;
  const states = (g: FakeChild) => g.written.filter(l => l === 'ON' || l === 'OFF');

  it('a background act (by name, a window message, a page act) keeps the window frame and never raises the full-screen glow', async () => {
    controlBanner.pin();
    const d = guardInputMethods({
      async invokeElement(_q: unknown) { return { success: true }; }, async deliverToWindow(_q: unknown) { return { ok: true }; },
      async navigate(_u: string) {}, async typeInField(_q: unknown) {},
    });
    await d.invokeElement({ name: 'Save' });
    await d.deliverToWindow({ processId: 100 });
    await d.navigate('https://example.com');
    await d.typeInField({ text: 'x' });
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    expect(outlines[0].written).toEqual(['TARGET 1440 100']);
    expect(glows).toHaveLength(1);
    expect(glows[0].written).toEqual([]);   // spawned hidden, never told to show
  });

  it('a foreground input raises the glow, and it goes down 5 s after the last one', async () => {
    controlBanner.pin();
    const d = guardInputMethods({ async typeText(_t: string) {}, async mouseClick(_x: number, _y: number) {} });
    await d.typeText('a');
    expect(states(glows[0])).toEqual(['ON']);
    vi.advanceTimersByTime(TAIL - 100);
    await d.mouseClick(1, 1);   // another input restarts the tail
    vi.advanceTimersByTime(TAIL - 100);
    expect(states(glows[0])).toEqual(['ON', 'ON']);
    vi.advanceTimersByTime(101);
    expect(states(glows[0])).toEqual(['ON', 'ON', 'OFF']);
    expect(outlines[0].killed).toBe(false);   // the window frame is untouched throughout
  });

  it('two foreground inputs 3 s apart keep the glow up, with no OFF between them', async () => {
    controlBanner.pin();
    const d = guardInputMethods({ async typeText(_t: string) {}, async mouseClick(_x: number, _y: number) {} });
    await d.typeText('a');
    vi.advanceTimersByTime(3_000);
    await d.mouseClick(1, 1);
    vi.advanceTimersByTime(3_000);
    expect(states(glows[0])).toEqual(['ON', 'ON']);   // the old 1.5 s tail sent OFF between them
  });

  it('the tail counts from when an input finishes, so a long input does not lose the glow', async () => {
    controlBanner.pin();
    let finish!: () => void;
    const d = guardInputMethods({ typeText(_t: string) { return new Promise<void>(r => { finish = r; }); } });
    const typing = d.typeText('a long text');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TAIL - 1_000);   // typing for almost the whole tail
    finish();
    await typing;
    await vi.advanceTimersByTimeAsync(TAIL - 100);     // announced > TAIL ago, finished < TAIL ago: still up
    expect(states(glows[0])).toEqual(['ON']);
    await vi.advanceTimersByTimeAsync(101);
    expect(states(glows[0])).toEqual(['ON', 'OFF']);
  });

  it('OFF comes 5 s after the last input ends, and not before', async () => {
    controlBanner.pin();
    const d = guardInputMethods({ async keyPress(_k: string) {} });
    await d.keyPress('a');
    vi.advanceTimersByTime(4_999);
    expect(states(glows[0])).toEqual(['ON']);
    vi.advanceTimersByTime(1);
    expect(states(glows[0])).toEqual(['ON', 'OFF']);
  });

  it('the pill says the mode first: background by default, foreground with the glow, background again after the tail', async () => {
    controlBanner.pin();
    const lines = () => spawned[0].written.filter(l => l.startsWith('ACTIVITY '));
    const d = guardInputMethods({
      async invokeElement(_q: unknown) { return { success: true }; }, async typeText(_t: string) {},
    });
    await d.invokeElement({ name: 'Save' });
    expect(lines()).toEqual(['ACTIVITY running in background · Clicking']);
    await d.typeText('a');
    expect(lines().at(-1)).toMatch(/^ACTIVITY requires foreground · Typing/);
    vi.advanceTimersByTime(TAIL + 1);
    // The glow went down, so did the mode, and what the foreground act did is not shown next to "background".
    expect(lines().at(-1)).toBe('ACTIVITY running in background');
    expect(lines().join(' ')).not.toMatch(/clawdcursor/i);                      // a host's own pill shows these lines too
  });

  it('a background act keeps its activity when the glow tail ends', async () => {
    controlBanner.pin();
    const lines = () => spawned[0].written.filter(l => l.startsWith('ACTIVITY '));
    const d = guardInputMethods({
      async invokeElement(_q: unknown) { return { success: true }; }, async typeText(_t: string) {},
    });
    await d.typeText('a');
    await d.invokeElement({ name: 'Save' });   // inside the tail: still "requires foreground"
    vi.advanceTimersByTime(TAIL + 1);
    expect(lines().at(-1)).toBe('ACTIVITY running in background · Clicking');
  });

  it('while the agent waits the pill says so, not a mode; the next act ends it', async () => {
    controlBanner.pin();
    const lines = () => spawned[0].written.filter(l => l.startsWith('ACTIVITY '));
    agentWaiting('waiting for Designcenter to load');
    expect(lines().at(-1)).toBe('ACTIVITY waiting for Designcenter to load');
    agentWaiting(null);
    expect(lines().at(-1)).toBe('ACTIVITY running in background');
    agentWaiting('waiting');
    const d = guardInputMethods({ async invokeElement(_q: unknown) { return { success: true }; } });
    await d.invokeElement({ name: 'Save' });
    expect(lines().at(-1)).toBe('ACTIVITY running in background · Clicking');
  });

  it('the Windows pill reads stdin as UTF-8, keeps one small size and runs long text like a marquee', () => {
    const ps = readFileSync(join(__dirname, '..', '..', 'scripts', 'banner.ps1'), 'utf8');
    expect(ps).toContain('new System.Text.UTF8Encoding(false)');   // "·" and "—" came out as box-drawing characters
    expect(ps).toContain("MeasureText('running in background', $activity.Font)");
    expect(ps).toContain('$colW = [Math]::Max($colW, $track.Width)');   // never the text's width
    expect(ps).toContain('if ($x -le -$script:loop) { $x += $script:loop }');
    expect(ps).toContain('$form.add_ActivityChanged([Action[string]]{');
    expect(ps).toContain("if ($null -eq $script:mic -or $script:mic -eq 'working') { Set-Activity $t; Update-Layout }");   // realtime: only while it works
  });

  it('the Windows pill handles realtime: MIC states, LEVEL bars, LINES thread; and stays the old pill until a MIC line', () => {
    const ps = readFileSync(join(__dirname, '..', '..', 'scripts', 'banner.ps1'), 'utf8');
    for (const m of ['line.StartsWith("MIC ")', 'line.StartsWith("LEVEL ")', 'line.StartsWith("LINES ")']) expect(ps).toContain(m);
    expect(ps).toContain("@('idle', 'listening', 'transcribing', 'working', 'dormant')");
    expect(ps).toContain("Set-Activity ''");                                  // blank when idle
    expect(ps).toContain("say 'hey realtime'");
    expect(ps).toContain('$script:mic = $null');                              // no MIC line: exactly the old pill
    expect(ps).toContain('Select-Object -Last 3');                            // the thread shows three lines
    expect(ps).toContain('public class Orb : Control');                       // the orb shows the mic's state
    for (const st of ['breathing', 'listening', 'searching', 'working']) expect(ps).toContain(`$dot.State = '${st}'`);
    expect(ps).not.toContain('MicIcon');
  });

  it('the card: Resume or a choice with text in the box sends the text too (Windows: Send-Click run for real; macOS: source)', () => {
    const dir = join(__dirname, '..', '..', 'scripts');
    const swift = readFileSync(join(dir, 'mac', 'overlay.swift'), 'utf8');
    expect(swift).toContain('sender.line == "BANNER_RESUME" || sender.line.hasPrefix("BANNER_CHOICE ")');
    expect(swift).toContain('sender.title + ": " + typed');
    expect(swift).toContain('emit("BANNER_REPLY " + Data(text.utf8).base64EncodedString())');
    if (process.platform !== 'win32') return;
    const ps = readFileSync(join(dir, 'banner.ps1'), 'utf8');
    const fn = /function Send-Click[\s\S]*?\n {4}}\n/.exec(ps)?.[0];
    expect(fn).toBeTruthy();
    // Send-Line and the card's controls stubbed; one line out per click.
    const script = `
      $choices = @('Work', 'Home')
      $script:out = @()
      function Send-Line([string]$l) { $script:out += $l }
      ${fn}
      $reply = New-Object psobject -Property @{ Text = '  café ✓  ' }
      Send-Click 'BANNER_RESUME'; Send-Click 'BANNER_CHOICE 1'; Send-Click 'BANNER_END'
      $reply.Text = '   '
      Send-Click 'BANNER_RESUME'; Send-Click 'BANNER_CHOICE 0'
      $script:out | ConvertTo-Json -Compress`;
    const out = execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      psOpts({ encoding: 'utf8' as const, timeout: 60_000, windowsHide: true }));
    const lines: string[] = JSON.parse(out);
    const b64 = (t: string) => 'BANNER_REPLY ' + Buffer.from(t, 'utf8').toString('base64');
    expect(lines).toEqual([b64('café ✓'), b64('Home: café ✓'), 'BANNER_END', 'BANNER_RESUME', 'BANNER_CHOICE 0']);
  }, 70_000);   // longer than PowerShell's own 60 s above: a busy machine starts it slowly

  it('no pill appears with an amber ring (it read as the agent outlining its own pill)', () => {
    for (const f of [['banner.ps1'], ['mac', 'overlay.swift']]) {
      const src = readFileSync(join(__dirname, '..', '..', 'scripts', ...f), 'utf8');
      expect(src).not.toMatch(/Start-Pulse|CLAWD_BANNER_RING|let appeared = Date\(\)/);
    }
  });

  it('does not send the same line twice while the mode holds', async () => {
    controlBanner.pin();
    const d = guardInputMethods({ async typeText(_t: string) {} });
    await d.typeText('a');
    await d.typeText('b');   // the glow is already up and the activity is the same
    vi.advanceTimersByTime(TAIL - 100);
    await d.typeText('c');
    expect(spawned[0].written.filter(l => l.startsWith('ACTIVITY '))).toEqual(['ACTIVITY requires foreground', expect.stringMatching(/^ACTIVITY requires foreground · Typing/)]);   // the mode first, then the activity; nothing after
  });

  it('an R2 burst keeps it up for the whole burst, then the tail', async () => {
    controlBanner.pin();
    const w = { processId: 42, handle: 900 };
    const user = { processId: 10, handle: 500 };
    let fg = user;
    let release!: () => void;
    const hold = new Promise<void>(r => { release = r; });
    const run = withForegroundBurst({
      getActiveWindow: async () => fg as never,
      focusWindow: async () => { fg = w; return true; },
      restoreForeground: async () => { fg = user; return true; },
      userIdle: async () => ({ tick: 1, idleMs: 5000 }),
      cursorPos: async () => null,
      mouseMove: async () => {},
    }, { processId: 42 }, async () => { await hold; });
    await vi.advanceTimersByTimeAsync(0);
    expect(states(glows[0])).toEqual(['ON']);
    await vi.advanceTimersByTimeAsync(10 * TAIL);   // far longer than the tail: still up, the burst is not over
    expect(states(glows[0])).toEqual(['ON']);
    release();
    await run;
    expect(states(glows[0])).toEqual(['ON', 'ON']);
    vi.advanceTimersByTime(TAIL + 1);
    expect(states(glows[0])).toEqual(['ON', 'ON', 'OFF']);
  });

  it('a paused burst turns the glow off at once (no tail), keeps the pill, and resume turns it back on', () => {
    controlBanner.pin();
    controlBanner.setActivity('Typing in Edge');
    controlBanner.burstEvent('start');
    controlBanner.burstEvent('pause');
    expect(states(glows[0])).toEqual(['ON', 'OFF']);
    expect(controlBanner.isVisible()).toBe(true);
    expect(spawned[0].written).toContain('ACTIVITY Paused — your turn');
    controlBanner.burstEvent('resume');
    expect(states(glows[0])).toEqual(['ON', 'OFF', 'ON']);
    expect(spawned[0].written.slice(-3)).toEqual(['ACTIVITY running in background · Typing in Edge', 'ORB working', 'ACTIVITY requires foreground · Typing in Edge']);   // the orb works again, the mode follows the glow
    vi.advanceTimersByTime(10 * TAIL);
    expect(states(glows[0])).toEqual(['ON', 'OFF', 'ON']);   // up for the rest of the burst
    controlBanner.burstEvent('pause');
    controlBanner.burstEvent('end');   // given up while paused: the glow is already down, nothing flashes
    vi.advanceTimersByTime(10 * TAIL);
    expect(states(glows[0])).toEqual(['ON', 'OFF', 'ON', 'OFF']);
  });

  // Three states (owner, 2026-11-18): background work = the outline; foreground input = the amber glow; the user's turn
  // (pause_for_user: sign-in, CAPTCHA, any step) = the full-screen BLUE glow and never an outline, as in v1.5.
  it('a pause shows the full-screen blue glow, up at once, and no outline; Resume goes back to the outline and the hidden amber glow', () => {
    const modes: unknown[] = [];
    controlBanner.__setGlowSpawnerForTests(mode => { modes.push(mode); const c = new FakeChild(); glows.push(c); return c as unknown as ChildProcess; });
    const liveOutlines = () => outlines.filter(o => !o.killed);
    controlBanner.pin();
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    controlBanner.showPaused({ id: 1, message: 'Sign in', since: 0 }, () => {});
    expect(glows[0].killed).toBe(true);                                      // the running glow went with the running form
    expect(modes[1]).toEqual({ paused: expect.objectContaining({ id: 1 }) });  // spawned paused: blue
    expect(states(glows[1])).toEqual(['ON']);                                // up for the whole pause
    expect(liveOutlines()).toEqual([]);                                      // and no outline
    controlBanner.foreground();
    controlBanner.burstEvent('pause');
    vi.advanceTimersByTime(10 * TAIL);
    expect(states(glows[1])).toEqual(['ON']);                                // nothing amber turns the blue glow off
    controlBanner.showRunning();
    expect(glows[1].killed).toBe(true);
    expect(modes[2]).toEqual({ paused: undefined });                         // amber again...
    expect(states(glows[2])).toEqual([]);                                    // ...hidden until foreground input
    expect(liveOutlines()[0].written).toEqual(['TARGET 1440 100']);          // the outline is back on the agent's window
    controlBanner.unpin();
    expect(glows[2].killed).toBe(true);
    expect(glowFlags(7)).toEqual(['-PillPid', '7']);
    expect(glowColorFlags(false, 'win32')).toEqual([]);
    expect(glowColorFlags(false, 'darwin')).toEqual([]);
    expect(glowColorFlags(true, 'win32')).toEqual(['-Color', '#3b82f6']);
    expect(glowColorFlags(true, 'darwin')).toEqual(['--color', '#3b82f6']);
  });
});

// Mac run 2026-11-18: no outline ever drew on macOS. Its windows have no number to give, so their handle is the process
// id (mac-ax.ts toWindow), and the drawer looked for a window numbered like the pid. 0 is its "the process's front window".
describe('the window number a TARGET line gives the outline drawer', () => {
  it('on macOS a handle that is only the process id is 0 (the process’s front window); a real window number is kept', () => {
    expect(outlineWindowNumber(4242, 4242, 'darwin')).toBe(0);
    expect(outlineWindowNumber(undefined, 4242, 'darwin')).toBe(0);
    expect(outlineWindowNumber(1440, 4242, 'darwin')).toBe(1440);
    expect(outlineWindowNumber(4242, 4242, 'linux')).toBe(0);
  });
  it('on Windows the handle is the window’s own (an HWND), whatever it equals', () => {
    expect(outlineWindowNumber(0x5a0, 100, 'win32')).toBe(0x5a0);
    expect(outlineWindowNumber(100, 100, 'win32')).toBe(100);
    expect(outlineWindowNumber('1440', 100, 'win32')).toBe(1440);
  });
});

// The user's turn (owner, 2026-11-18): Pause on the pill holds the agent until Resume there; a takeover says "your turn".
// No glow while they work: the blue one is for pause_for_user alone.
describe('the pill\'s Pause and Resume', () => {
  const states = (g: FakeChild) => g.written.filter(l => l === 'ON' || l === 'OFF');
  /** A line on the pill's stdout, delivered (readline reads it on a later tick). */
  const fromPill = (c: FakeChild, line: string) => new Promise<void>(resolve => {
    c.stdout.write(`${line}\n`);
    setImmediate(resolve);
    vi.advanceTimersByTime(0);
  });
  afterEach(() => releaseHold('test'));

  it('Pause holds the agent: the pill says Paused and offers Resume, no glow, and it stays up past the idle hide; Resume goes on', async () => {
    controlBanner.touch();
    controlBanner.setActivity('Typing in Edge');
    await fromPill(spawned[0], 'BANNER_PAUSE');
    expect(isHeld()).toBe(true);
    expect(spawned[0].written).toEqual(expect.arrayContaining(['ACTIVITY Paused', 'ORB paused', 'HELD ON']));   // the orb stops, in grey
    controlBanner.foreground();                       // nothing turns the glow on while they hold it
    expect(states(glows[0])).not.toContain('ON');
    controlBanner.setActivity('Clicking in Edge');    // shown once it is the agent's turn again, not over "Paused"
    expect(spawned[0].written.filter(l => l.startsWith('ACTIVITY ')).at(-1)).toBe('ACTIVITY Paused');
    vi.advanceTimersByTime(120_000);
    expect(spawned[0].killed).toBe(false);            // its Resume is the way back: never hidden while held
    await fromPill(spawned[0], 'BANNER_RESUME');
    expect(isHeld()).toBe(false);
    expect(spawned[0].written.slice(-3)).toEqual(['ACTIVITY running in background · Clicking in Edge', 'ORB working', 'HELD OFF']);
    vi.advanceTimersByTime(31_000);
    expect(spawned[0].killed).toBe(true);             // back to the agent: the idle hide counts again
  });

  it('realtime\'s lines reach the pill on Windows and macOS (both pills read them), not on Linux (its pill does not yet)', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const menu = { title: 'clawdcursor realtime', state: 'Ready', kind: 'ok', items: [{ id: 'stop', label: 'Stop' }] };
    try {
      for (const os of ['win32', 'darwin', 'linux']) {
        Object.defineProperty(process, 'platform', { value: os });
        controlBanner.__resetForTests();
        controlBanner.pin();
        controlBanner.realtimeMic('listening');
        controlBanner.realtimeLevel(0.5);
        controlBanner.realtimeLines([{ t: 'You: hello' }]);
        const took = controlBanner.realtimeMenu(menu);
        const lines = spawned.at(-1)!.written.filter(l => /^(MIC|LEVEL|LINES|MENU) /.test(l));
        if (os === 'linux') { expect(lines, os).toEqual([]); expect(took).toBe(false); }
        else {
          expect(lines, os).toEqual(['MIC listening', 'LEVEL 0.50', 'LINES [{"t":"You: hello","d":false}]', 'MENU {"title":"clawdcursor realtime","state":"Ready","kind":"ok","items":[{"id":"stop","label":"Stop"}]}']);
          expect(took).toBe(true);
        }
      }
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('a text over the pill\'s limit ends on a whole word and "…": never in the middle of a word, never with no sign that more followed', () => {
    expect(cutWords('Pressing keys in Google Chrome', 60)).toBe('Pressing keys in Google Chrome');
    const long = 'Clicking the Add to basket and continue to checkout button in Microsoft Edge';
    const cutAt = cutWords(long, 60);
    expect(cutAt).toBe('Clicking the Add to basket and continue to checkout button\u2026');
    expect(Array.from(cutAt).length).toBeLessThanOrEqual(60);
    expect(long.startsWith(cutAt.slice(0, -1))).toBe(true);
    expect(long[cutAt.length - 1]).toBe(' ');                              // the cut is at a space of the original
    expect(cutWords('x'.repeat(80), 60)).toBe('x'.repeat(59) + '\u2026');   // one word longer than the limit: cut inside, marked
  });

  it('a line of realtime\'s own goes to the card on screen, with or without a text box (NOTE, base64), an empty one too: Windows and macOS', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      for (const os of ['win32', 'darwin', 'linux']) {
        Object.defineProperty(process, 'platform', { value: os });
        controlBanner.__resetForTests();
        expect(controlBanner.cardNote('no card'), os).toBe(false);
        controlBanner.showPaused({ id: 1, message: 'Send it?', since: 0, choices: ['Yes', 'No'] }, () => {});
        const took = [controlBanner.cardNote('Was that a yes? Say "yes" or "no".'), controlBanner.cardNote('')];
        const sent = spawned.at(-1)!.written.filter(l => l.startsWith('NOTE'));
        expect(took, os).toEqual(os === 'linux' ? [false, false] : [true, true]);
        expect(sent.map(l => Buffer.from(l.slice(4), 'base64').toString('utf8')), os).toEqual(os === 'linux' ? [] : ['Was that a yes? Say "yes" or "no".', '']);
        controlBanner.showRunning();
      }
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('the words said so far in answer to a card go to the card\'s text box (DRAFT, base64): Windows and macOS, a card with a box only', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      for (const os of ['win32', 'darwin', 'linux']) {
        Object.defineProperty(process, 'platform', { value: os });
        controlBanner.__resetForTests();
        expect(controlBanner.cardDraft('no card')).toBe(false);
        controlBanner.showPaused({ id: 1, message: 'Which one?', since: 0, choices: ['A', 'B'] }, () => {});
        expect(controlBanner.cardDraft('no box on this card'), os).toBe(false);
        controlBanner.showRunning();
        controlBanner.showPaused({ id: 2, message: 'Who to?', since: 0, input: {} }, () => {});
        const took = controlBanner.cardDraft('Just say hi,\nhow are you? \u{1F600}');
        const sent = spawned.at(-1)!.written.filter(l => l.startsWith('DRAFT '));
        if (os === 'linux') { expect(took).toBe(false); expect(sent).toEqual([]); }
        else {
          expect(took, os).toBe(true);
          expect(sent.map(l => Buffer.from(l.slice(6), 'base64').toString('utf8')), os).toEqual(['Just say hi, how are you? \u{1F600}']);
        }
        controlBanner.showRunning();
      }
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it.runIf(process.platform === 'win32')('text bound for the pill is cut by code point: an emoji at the limit is whole or gone, never half', () => {
    controlBanner.pin();
    controlBanner.realtimeMic('idle');
    controlBanner.realtimeLines([{ t: 'a'.repeat(598) + '\u{1F600}tail' }]);
    const sent = spawned[0].written.filter(l => l.startsWith('LINES ')).at(-1)!;
    expect(JSON.parse(sent.slice(6))[0].t).toBe('a'.repeat(598) + '\u{1F600}\u2026');
    controlBanner.setActivity('b'.repeat(58) + '\u{1F600}tail');
    const act = spawned[0].written.filter(l => l.startsWith('ACTIVITY ')).at(-1)!;
    expect(act).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(act).toContain('\u{1F600}\u2026');
    expect(controlBanner.realtimeMenu({ title: 'x', state: 'c'.repeat(79) + '\u{1F600}z', kind: 'ok', items: [{ id: 'a', label: 'd'.repeat(59) + '\u{1F600}z' }] })).toBe(true);
    const menu = spawned[0].written.filter(l => l.startsWith('MENU ')).at(-1)!;
    expect(menu).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it.runIf(process.platform === 'win32')('the right-click menu goes to the pill as MENU, again for a pill drawn again, and CHOOSE answers only with an id of the last menu', async () => {
    controlBanner.pin();
    controlBanner.realtimeMic('idle');
    const chosen: string[] = [];
    controlBanner.onMenuChoice(id => chosen.push(id));
    expect(controlBanner.realtimeMenu({ title: 'clawdcursor realtime', state: 'Ready', kind: 'ok', items: [{ id: 'stop', label: 'Stop' }, { id: 'quit', label: 'Quit realtime' }] })).toBe(true);
    expect(spawned[0].written.at(-1)).toBe('MENU {"title":"clawdcursor realtime","state":"Ready","kind":"ok","items":[{"id":"stop","label":"Stop"},{"id":"quit","label":"Quit realtime"}]}');
    const stops: number[] = [];
    controlBanner.configure({ onStopRequested: () => stops.push(1) });
    expect(controlBanner.realtimeMenu({ nope: 1 })).toBe(false);
    await fromPill(spawned[0], 'CHOOSE stop');          // Stop is the pill's own Stop: done here, not sent on
    await fromPill(spawned[0], 'CHOOSE quit');
    await fromPill(spawned[0], 'CHOOSE pause');         // not in this menu
    await fromPill(spawned[0], 'CHOOSE stop now');      // not an id
    expect(stops).toEqual([1]);
    expect(chosen).toEqual(['quit']);
  });

  // Realtime's pill is its interface: if its process ends while realtime runs (and we did not end it), it is drawn again.
  describe.runIf(process.platform === 'win32')('realtime: a pill that exits is drawn again', () => {
    const realtime = () => {
      controlBanner.pin();
      controlBanner.realtimeMic('idle');
      controlBanner.realtimeLines([{ t: 'You: hello' }, { t: 'Hi there', d: true }]);
    };

    it('a pill that exits is spawned again and gets MIC and LINES again', () => {
      realtime();
      expect(spawned).toHaveLength(1);
      spawned[0].emit('exit', 1);                      // the process ended by itself, as after a crash
      expect(spawned).toHaveLength(2);
      expect(spawned[1].written).toContain('MIC idle');
      expect(spawned[1].written.some(l => l.startsWith('LINES ') && l.includes('Hi there'))).toBe(true);
      expect(controlBanner.isVisible()).toBe(true);
    });

    it('at most 3 in 60 s: the 4th exit stays down, and the next realtimeMic draws it again', () => {
      realtime();
      for (let i = 0; i < 3; i++) { spawned.at(-1)!.emit('exit', 1); vi.advanceTimersByTime(1000); }
      expect(spawned).toHaveLength(4);
      spawned.at(-1)!.emit('exit', 1);
      expect(spawned).toHaveLength(4);                 // given up
      expect(controlBanner.isVisible()).toBe(false);
      controlBanner.realtimeMic('listening');          // finds no pill, but the cap holds: 3 spawns in 60 s
      expect(spawned).toHaveLength(4);
      vi.advanceTimersByTime(61_000);                  // the window has passed
      controlBanner.realtimeMic('transcribing');
      expect(spawned).toHaveLength(5);
      expect(spawned[4].written).toContain('MIC transcribing');
    });

    it('a pill that cannot start is not respawned on every mic change: at most 3 in 60 s', () => {
      realtime();
      for (let i = 0; i < 40; i++) {
        spawned.at(-1)!.emit('exit', 1);               // exits at once
        controlBanner.realtimeMic(i % 2 ? 'listening' : 'transcribing');
        vi.advanceTimersByTime(500);
      }
      expect(spawned.length - 1).toBeLessThanOrEqual(3);
    });

    it('a pill that lived more than 10 s and then died is drawn again, with a fresh count', () => {
      realtime();
      for (let i = 0; i < 3; i++) { spawned.at(-1)!.emit('exit', 1); }   // three quick deaths use up the cap
      expect(spawned).toHaveLength(4);
      vi.advanceTimersByTime(11_000);
      spawned.at(-1)!.emit('exit', 0);                 // the 4th pill had lived 11 s
      expect(spawned).toHaveLength(5);
      spawned.at(-1)!.emit('exit', 1);
      expect(spawned).toHaveLength(6);                 // the history was forgotten: the cap starts again
    });

    it('revives are counted per minute: exits a minute apart never run out', () => {
      realtime();
      for (let i = 0; i < 6; i++) { spawned.at(-1)!.emit('exit', 1); vi.advanceTimersByTime(61_000); }
      expect(spawned).toHaveLength(7);
    });

    it('no respawn after our own ends: a pause card, a hide, unpin, and setEnabled(false)', () => {
      realtime();
      controlBanner.showPaused({ id: 1, message: 'Sign in', since: 0 }, () => {});   // killChildren, then the card
      expect(spawned).toHaveLength(2);                 // the card only
      expect(spawned[1].killed).toBe(false);
      controlBanner.showRunning();                     // the card goes, the pinned pill is drawn again by design
      const n = spawned.length;
      expect(spawned[1].killed).toBe(true);
      expect(spawned).toHaveLength(n);
      controlBanner.unpin();
      expect(spawned).toHaveLength(n);
      expect(controlBanner.isVisible()).toBe(false);
      controlBanner.pin();
      const m = spawned.length;
      controlBanner.setEnabled(false);
      expect(spawned).toHaveLength(m);
      expect(controlBanner.isVisible()).toBe(false);
    });

    it('no respawn after a forced hide', () => {
      realtime();
      (controlBanner as unknown as { forceHide(): void }).forceHide();
      expect(spawned).toHaveLength(1);
      expect(controlBanner.isVisible()).toBe(false);
    });

    it('no respawn when realtime is not on, or the banner is not pinned', () => {
      controlBanner.pin();                             // no realtimeMic: an ordinary agent pill
      spawned[0].emit('exit', 1);
      expect(spawned).toHaveLength(1);
      controlBanner.__resetForTests();
      controlBanner.__setPlatformEnabledForTests(true);
      controlBanner.pin();
      controlBanner.realtimeMic('idle');
      controlBanner.unpin();
      controlBanner.realtimeMic('listening');          // not pinned: nothing to bring back
      expect(spawned).toHaveLength(2);
      expect(controlBanner.isVisible()).toBe(false);
    });
  });

  it.runIf(process.platform === 'win32')('the play button: LISTEN reaches realtime only while realtime runs', async () => {
    controlBanner.pin();
    let n = 0;
    controlBanner.onListenClick(() => n++);
    await fromPill(spawned[0], 'LISTEN');       // no realtime state yet: dropped
    controlBanner.realtimeMic('dormant');
    await fromPill(spawned[0], 'LISTEN');
    await fromPill(spawned[0], 'LISTEN now');   // not the line
    expect(n).toBe(1);
  });

  it('both pills have it: Pause prints BANNER_PAUSE, HELD ON makes it Resume (BANNER_RESUME), and a click never closes the pill', () => {
    const read = (...p: string[]) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', ...p), 'utf8');
    const ps = read('banner.ps1');
    expect(ps).toMatch(/\$hold\.Tag\s+= 'BANNER_PAUSE'/);
    expect(ps).toMatch(/\$hold\.Tag = 'BANNER_RESUME'/);
    expect(ps).toMatch(/line == "HELD ON" \|\| line == "HELD OFF"/);
    expect(ps).toMatch(/\$hold\.Add_Click\(\{ \[Console\]::Out\.WriteLine/);   // a line only: Send-Line would close the pill
    const swift = read('mac', 'overlay.swift');
    expect(swift).toMatch(/makeButton\("Pause", "BANNER_PAUSE"/);
    expect(swift).toMatch(/hold\.line = on \? "BANNER_RESUME" : "BANNER_PAUSE"/);
    expect(swift).toMatch(/line == "HELD ON" \|\| line == "HELD OFF"/);
    expect(swift).toMatch(/@objc func holdClicked\(_ sender: FirstClickButton\) \{\s*emit\(sender\.line\)\s*\}/);
  });

  // The orb (Thinking Orbs, owner 2026-11-18): working (amber orbits), paused (stopped, grey) on "ORB paused", and the
  // library's "listening" wave in blue on the card that waits for the user. Both drawers, read from the source.
  it('both pills’ orbs change: ORB lines set the running one, and the waiting card’s orb is the listening wave', () => {
    const read = (...p: string[]) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', ...p), 'utf8');
    const ps = read('banner.ps1');
    expect(ps).toMatch(/line\.StartsWith\("ORB "\)/);
    expect(ps).toMatch(/\$form\.add_OrbChanged\(\[Action\[string\]\]\{ param\(\$s\) \$dot\.State = \$s \}\)/);
    expect(ps).toMatch(/\$dot\.State\s+= 'listening'/);
    expect(ps).toMatch(/OrbEngine\.Frame\(mode, 20, frozen \? frozenT : Now\(\)\)/);   // the library's geometry; paused = the frame stops
    const swift = read('mac', 'overlay.swift');
    expect(swift).toMatch(/line\.hasPrefix\("ORB "\)/);
    expect(swift).toMatch(/dot\.state = "listening"/);
    expect(swift).toMatch(/if state == "listening" \{/);
    expect(swift).toMatch(/let t = state == "paused" \? frozen : clock\(state\)/);
  });

  it('a pill shown again while held offers Resume at once', async () => {
    controlBanner.touch();
    await fromPill(spawned[0], 'BANNER_PAUSE');
    controlBanner.showPaused({ id: 7, message: 'Pick one', since: 0 }, () => {});
    controlBanner.showRunning();
    expect(spawned.at(-1)!.written).toContain('HELD ON');
    expect(spawned.at(-1)!.written).toContain('ORB paused');   // ...and its orb is stopped
  });

  it('a takeover says "your turn" with the glow down, and its end gives the agent\'s label back', () => {
    controlBanner.pin();
    controlBanner.setActivity('Typing in Edge');
    controlBanner.foreground();
    controlBanner.holdEvent('takeover');
    expect(states(glows[0])).toEqual(['ON', 'OFF']);
    expect(spawned[0].written.slice(-2)).toEqual(['ACTIVITY Paused — your turn', 'ORB paused']);
    expect(spawned[0].written).not.toContain('HELD ON');   // no Resume button: it goes on by itself if they stop
    controlBanner.holdEvent('resumed');
    expect(spawned[0].written.slice(-2)).toEqual(['ACTIVITY running in background · Typing in Edge', 'ORB working']);
  });
});

// The drawers put real windows on screen, so these read the source: the window frame never sizes to a screen; the glow
// is the full-screen drawer, hidden until told ON.
describe('the full-screen glow is the foreground-mode drawer only', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');

  it('no outline drawer sizes a window to a screen; only the glow drawer does, and it starts hidden', () => {
    const glow = read('scripts', 'edge-glow.ps1');
    expect(glow).toContain('Monitors()');
    for (const style of ['0x00080000', '0x00000020', '0x08000000', '0x00000080']) expect(glow).toContain(style);
    expect(glow).toContain('bool shown = false;');
    expect(glow).toContain('bool want = on && ');
    // It fades: in over 250 ms, out over 600 ms, hidden only at level 0, and the pulse starts dim each time it comes up.
    expect(glow).toContain('level + dt / 250.0');
    expect(glow).toContain('level - dt / 600.0');
    expect(glow).toContain('if (level <= 0 && shown)');
    expect(glow).toContain('pulseStart = now;');
    expect(glow).toContain('* level);');
    const mac = read('scripts', 'mac', 'overlay.swift');
    expect(mac).toContain('ctx.duration = 0.25');
    expect(mac).toContain('ctx.duration = 0.6');
    expect(mac).toMatch(/if self\?\.glowShown == false \{ win\.orderOut\(nil\) \}/);
    expect(read('scripts', 'window-outline.ps1')).not.toMatch(/AllScreens|PrimaryScreen|\.Bounds\b/);
    const swift = read('scripts', 'mac', 'overlay.swift');
    expect(swift.slice(swift.indexOf('func windowOutline()'), swift.indexOf('// The ghost cursor'))).not.toMatch(/screen\.frame|NSScreen\.screens/);
    const py = read('scripts', 'linux', 'overlay.py');
    const start = py.indexOf('def run_outline(');
    expect(py.slice(start, py.indexOf('\ndef ', start + 1))).not.toMatch(/get_monitor|get_n_monitors/);
  });

  it('the pill\'s orb is still where the OS is set to reduce motion (#392)', () => {
    expect(read('scripts', 'banner.ps1')).toContain('if (SystemParametersInfo(0x1042, 0, out animate, 0) && !animate) return;');
    const swift = read('scripts', 'mac', 'overlay.swift');
    expect(swift).toContain('if window == nil || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { return }');
  });

  it('both pills keep the orb: no mascot in the pill (owner, 2026-11-18)', () => {
    const pill = read('scripts', 'banner.ps1');
    expect(pill).toContain('public class Orb : Control');
    expect(pill).not.toMatch(/class Mascot|MASCOT/);
    const swift = read('scripts', 'mac', 'overlay.swift');
    expect(swift).toContain('let orb = makeOrb()');
    expect(swift).not.toMatch(/MascotView|makeMascot|MASCOT/);
  });

  it('the macOS outline is the 2.0 border: 3 pt inside the agent\'s window, amber (blue when paused), still, click-through, under the pill', () => {
    const swift = read('scripts', 'mac', 'overlay.swift');
    const outline = swift.slice(swift.indexOf('func makeOutlineWindow()'), swift.indexOf('// The ghost cursor'));
    expect(outline).toContain('view.layer?.borderColor = hexColor(outlineColor).cgColor');
    expect(outline).toContain('view.layer?.borderWidth = 3');
    expect(outline).toContain('win.ignoresMouseEvents = true');
    expect(outline).toContain('win.level = .normal');   // ordered just above the agent's window, not above the user's
    expect(outline).toContain('win.sharingType = .none');
    expect(swift).toContain('panel.level = .screenSaver');
    // Drawn once: no beam layers and nothing animated.
    expect(outline).not.toMatch(/CAShapeLayer|CAGradientLayer|CABasicAnimation|CAKeyframeAnimation|lineDashPhase/);
  });

  it('the macOS outline goes only round a window that is on screen and can be seen', () => {
    const swift = read('scripts', 'mac', 'overlay.swift');
    const find = swift.slice(swift.indexOf('func seenFrame('), swift.indexOf('func makeOutlineWindow()'));
    expect(find).toContain('CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)');
    expect(find).toContain('((w[kCGWindowAlpha as String] as? Double) ?? 1) > 0.01');
    expect(find).toContain('rect.width >= 40, rect.height >= 40');
    // No stand-in: with no such window nothing is drawn (the pill alone shows control).
    expect(find).not.toMatch(/mouseLocation|visibleFrame|pointerScreen/);
    expect(swift).toMatch(/line == "TARGET" \|\| line\.hasPrefix\("TARGET "\)/);
  });

  it('the Windows pill stays in front, can be dragged, and shows an amber outline when it appears', () => {
    const ps = read('scripts', 'banner.ps1');
    // In front: re-asserted on the existing timers, only when a visible window is above it, never activating.
    expect(ps).toContain('SetWindowPos(Handle, (IntPtr)(-1), 0, 0, 0, 0, 0x13)');   // HWND_TOPMOST, NOACTIVATE|NOMOVE|NOSIZE
    expect(ps).toContain('if (IsWindowVisible(w))');
    expect((ps.match(/\$form\.KeepOnTop\(\)/g) ?? []).length).toBe(2);   // the running and the paused timer
    // Dragging: by hand with the mouse, on the body only; the position is kept, on screen, instead of top-centre.
    expect(ps).toContain('function Enable-Drag(');
    expect(ps).toContain('foreach ($c in @($form, $dot, $status, $brand, $track, $activity, $elapsed, $hair)) { Enable-Drag $c }');
    expect(ps).toContain('foreach ($c in @($form, $dot, $title, $msg)) { Enable-Drag $c }');
    expect(ps).not.toMatch(/Enable-Drag \$(stop|yes|no|send|reply)/);
    expect(ps).toContain('if ($script:userPos) { $at = Get-OnScreen $script:userPos $f }');
  });

  it('the Windows pill menu is realtime-only: every path to it goes through Show-Menu, which returns before the first MIC line', () => {
    const ps = read('scripts', 'banner.ps1');
    const fn = /function Show-Menu \{([\s\S]*?)\n\}/.exec(ps)?.[1] ?? '';
    expect(fn.indexOf('if ($null -eq $script:mic) { return }')).toBeGreaterThanOrEqual(0);
    expect(fn.indexOf('if ($null -eq $script:mic)')).toBeLessThan(fn.indexOf('$menu.Open('));
    // The only callers: the right-click handler and the test command; nothing else opens the menu.
    expect((ps.match(/\$menu\.Open\(/g) ?? []).length).toBe(1);
    expect((ps.match(/Show-Menu/g) ?? []).length).toBe(3);   // the definition, the right-click, MENUOPEN
  });

  it('the Windows pill is high definition: per-monitor-v2 DPI before any window, sizes through Px, a smooth layered backdrop under it', () => {
    const ps = read('scripts', 'banner.ps1');
    // DPI: set for the thread before the form exists (as edge-glow.ps1 does), re-read when the monitor changes.
    expect(ps).toContain('SetThreadDpiAwarenessContext(new IntPtr(-4))');
    expect(ps.indexOf('[NoActivateBannerForm]::EnableDpiAwareness()')).toBeLessThan(ps.indexOf('$form = New-Object NoActivateBannerForm'));
    expect(ps).toContain('m.Msg == 0x02E0');   // WM_DPICHANGED
    expect(ps).toContain('function Px(');
    expect(ps).toContain('GraphicsUnit]::Pixel');
    // The backdrop: layered + click-through + tool window + never activating, out of captures, 32-bit premultiplied.
    for (const style of ['0x00080000', '0x00000020', '0x08000000', '0x00000080']) expect(ps).toContain(`p.ExStyle |= ${style}`);
    expect(ps).toContain('public class PillBackdrop : Form');
    expect(ps).toContain('PixelFormat.Format32bppPArgb');
    expect(ps).toContain('UpdateLayeredWindow(hwnd, IntPtr.Zero, ref dst');
    expect(ps).toContain('SetWindowPos(hwnd, above, 0, 0, 0, 0, 0x13)');   // directly under the pill, never activating
    expect(ps.match(/SetWindowDisplayAffinity\(Handle, 0x11\)/g)).toHaveLength(3);   // the pill, its backdrop and the menu
    // The pill keeps a region, inset so its jagged edge lies over the backdrop's fill.
    expect(ps).toContain('$inset = [Math]::Max(1, [int][Math]::Ceiling(1.5 * $script:scale))');
    // No running light around the edge; the orb animates at about 30 fps, only while it is on screen.
    expect(ps).toContain('tick.Interval = 33;');
    expect(ps).toContain('if (Visible) tick.Start(); else tick.Stop();');
  });

  it('the Windows pill has a right-click menu: MENU <json> in, drawn by the pill, CHOOSE <id> out; ids validated; Pause and Stop stay', () => {
    const ps = read('scripts', 'banner.ps1');
    expect(ps).toContain('line.StartsWith("MENU ")');
    expect(ps).toContain("'^[a-z0-9:._-]{1,80}$'");                       // the protocol's id rule, checked again here
    expect(ps).toContain('Limit-Text $it.label 60');
    expect(ps).toContain('Limit-Text $it.hint 30');
    expect(ps).toContain("'CHOOSE ' + $id");
    expect(ps).toContain("if ($e.Button -eq 'Right') { Show-Menu }");
    expect(ps).toContain('public class PillMenu : Form');
    expect(ps).toContain('if (n > 0 && n * rowH > left) rowH = Math.Max(S(18), left / n);');   // it does not scroll: a long list still fits a small screen
    expect(ps).toContain('p.ExStyle |= 0x00000080;   // WS_EX_TOOLWINDOW');
    expect(ps.match(/SetWindowDisplayAffinity\(Handle, 0x11\)/g)).toHaveLength(3);   // the pill, its backdrop and the menu
    expect(ps).toContain('lastButton == MouseButtons.Left');              // a right-click never presses Pause or Stop
    expect(ps).toContain('$hold.Add_Click(');
    expect(ps).toContain('$stop.Add_Click($stopHandler)');
  });

  it('the Windows pill has a play button while the mic is dormant or idle, which writes LISTEN and nothing else', () => {
    const ps = read('scripts', 'banner.ps1');
    expect(ps).toContain("$listen.Add_Click({ [Console]::Out.WriteLine('LISTEN'); [Console]::Out.Flush() })");
    expect(ps).toContain("$canListen = ($script:mic -eq 'dormant') -or ($script:mic -eq 'idle')");
    expect(ps).toContain('$listen.Visible = $canListen');
    expect(ps).toContain('$listen.Location = $hold.Location');      // the slot Pause uses
  });

  // Realtime's pill is its interface: Stop stops the work and the pill stays; a double-click copies and never stops.
  it('the Windows pill in realtime: Stop and a double-click never close it, a double-click copies, and outside realtime both still stop', () => {
    const ps = read('scripts', 'banner.ps1');
    const stop = ps.slice(ps.indexOf('$stopHandler = {'), ps.indexOf('$stop.Add_Click($stopHandler)'));
    const dbl = ps.slice(ps.indexOf('$doubleClickHandler = {'), ps.indexOf('$stop.Add_Click($stopHandler)'));
    // Stop: in realtime it writes the line and flushes, with no Send-Line (which hides and closes the form).
    expect(stop).toContain("if ($null -ne $script:mic) { [Console]::Out.WriteLine('BANNER_STOP'); [Console]::Out.Flush() }");
    expect(stop).toContain("else { Send-Line 'BANNER_STOP' }");
    // Double-click: only a pill that is not in realtime stops (the kill switch); in realtime it can only copy.
    expect(dbl).toContain("if ($null -eq $script:mic) { Send-Line 'BANNER_STOP'; return }");
    expect(dbl.match(/BANNER_STOP/g)).toHaveLength(1);
    expect(dbl).not.toContain('Console');
    expect(dbl).toContain('Copy-Text');
    expect(ps).toContain('$form.Add_MouseDoubleClick($doubleClickHandler)');
    expect(ps).toContain('$c.Add_MouseDoubleClick($doubleClickHandler)');
    expect(ps).not.toMatch(/Add_MouseDoubleClick\(\$stopHandler\)/);
    // Copy: the clipboard call that retries and never takes focus, feedback restored only if the row lives on.
    expect(ps).toContain('[System.Windows.Forms.Clipboard]::SetDataObject($text, $true, 5, 100)');
    expect(ps).toContain('-not $d.ctl.IsDisposed');
    expect(ps).toContain("Couldn't copy");
    // The thread lines and the paused card's message copy; the "You:" label is not part of the copied text.
    expect(ps).toMatch(/\$l\.Add_MouseDoubleClick\(\{[\s\S]*?Substring\(4\)[\s\S]*?Copy-Text \$t \$s/);
    expect(ps).toContain("$msg.Add_MouseDoubleClick({ param($s, $e) if ($e.Button -eq 'Left') { Copy-Text ([string]$s.Text) $s } })");
    // Send-Line is the only function that closes the form, and neither new handler's realtime path calls it.
    expect(ps.match(/\$form\.Close\(\)/g)).toHaveLength(1);
  });

  it('the Windows outline is click-through, never activates, and stays out of captures', () => {
    const ps = read('scripts', 'window-outline.ps1');
    for (const style of ['0x00080000', '0x00000020', '0x08000000', '0x00000080']) expect(ps).toContain(style);
    expect(ps).toContain('SetWindowDisplayAffinity(Handle, 0x11)');
    // Where the frame is, and where the border goes, are physical pixels on every monitor (per-monitor-v2).
    expect(ps).toContain('SetThreadDpiAwarenessContext([IntPtr](-4))');
    // Re-placed only when it moved or is no longer above its window (walking up the z-order), never on every poll.
    expect(ps).toContain('if (placed && !moved) return;');
    // TARGET and HIDE act on receipt, not on the next poll: a capture follows HIDE after 90 ms.
    expect(ps).toContain('BeginInvoke((Action)FollowAll)');
    // A byte-order mark in front of the first line (a .NET parent) does not lose the command.
    expect(ps).toContain('p[0].EndsWith("TARGET")');
    expect(ps).toContain('p[0].EndsWith("HIDE")');
  });

  it('the Windows outline is the thin border of 2.0.0: solid, opaque, 3 px at 100%, hollow, rounded like the window', () => {
    const ps = read('scripts', 'window-outline.ps1');
    expect(ps).toContain("[string]$Color     = '#f59e0b'");
    expect(ps).toContain('[int]   $Thickness = 3,');
    // The paused form's flag is a parameter of its own: the drawer does not depend on it landing in $args.
    expect(ps).toContain('[switch]$Paused');
    expect(ps).toContain('SetLayeredWindowAttributes(Handle, 0, 255, 2)');
    expect(ps).toContain('int b = Math.Max(2, (int)Math.Round(thickness * dpi / 96.0));');
    expect(ps).toContain('CombineRgn(frame, frame, hole, 4)');
    // Nothing of the beam: no per-pixel strips, no monitor frame for the desktop, no window title for the pill to find.
    expect(ps).not.toMatch(/UpdateLayeredWindow|BeamStrip|EnumDisplayMonitors|CLAWD_PILL_PID|IsDesktop|clawdcursor beam/);
    expect(read('scripts', 'banner.ps1')).not.toMatch(/clawdcursor beam|Raise\(\)/);
  });

  // A window can be the one in front while Windows shows nothing of it (hidden, or cloaked on another virtual desktop),
  // and its frame bounds still read as if it were there: the outline then framed empty space.
  it('the Windows outline goes round no window that Windows does not show, even the one in front', () => {
    const ps = read('scripts', 'window-outline.ps1');
    expect(ps).toContain('static extern bool IsWindowVisible(IntPtr hWnd);');
    expect(ps).toMatch(/!IsIconic\(t\)\s+&& IsWindowVisible\(t\)/);
    expect(ps).toContain('(DwmGetWindowAttribute(t, 14, out cloaked, 4) != 0 || cloaked == 0)');   // DWMWA_CLOAKED
  });

  // Plan (h): an agent window has its border while it is visible, in front or not, without drawing over the user's window.
  it('the Windows outline is not topmost: it sits directly above its window, and shows while that window is not in front', () => {
    const ps = read('scripts', 'window-outline.ps1');
    expect(ps).not.toContain('GetForegroundWindow');
    expect(ps).not.toContain('ExStyle |= 0x00000008');
    expect(ps).toContain('IntPtr above = GetWindow(target, 3); // GW_HWNDPREV');
    expect(ps).toContain('SetWindowPos(Handle, above, ');
    expect(ps).not.toContain('new IntPtr(-1)');
  });

  it('with several agent windows only the one it works in now is outlined (Windows)', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    let fg: { processId: number; processName: string; handle: number } = { processId: 100, processName: 'msedge', handle: 0x5a0 };
    __setForegroundReaderForTests(async () => fg);
    try {
      controlBanner.pin();
      const d = guardInputMethods({ async keyPress(_k: string) {}, async focusWindow(_q: unknown) { fg = { processId: 300, processName: 'notepad', handle: 0x7b2 }; return true; } });
      await d.keyPress('a');
      await d.focusWindow({ processId: 300 });
      await d.keyPress('b');
      expect(outlines[0].written).toEqual(['TARGET 1440 100', 'TARGET 1970 300']);   // not "1970 300 1440 100" (owner, 2026-11-19)
    } finally {
      Object.defineProperty(process, 'platform', platform);
      __setForegroundReaderForTests(null);
    }
  });
});

describe('the window frame never goes round clawdcursor\'s own windows', () => {
  it('a working window or an agent window that is an overlay is never sent as a TARGET', () => {
    setOwnUiPids(() => [777]);
    try {
      controlBanner.pin();
      controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
      controlBanner.setWorkingWindow({ processId: 777, handle: 0x9f0 });
      expect(outlines[0].written).toEqual(['TARGET 1440 100']);
    } finally {
      setOwnUiPids(() => [...controlBanner.overlayPids()]);
    }
  });

  it('the pill\'s own window is never outlined, even named as the working window', () => {
    controlBanner.__setSpawnerForTests(() => { const c = Object.assign(new FakeChild(), { pid: 4242 }); spawned.push(c); return c as unknown as ChildProcess; });
    controlBanner.pin();
    expect(controlBanner.overlayPids()).toContain(4242);
    controlBanner.setWorkingWindow({ processId: 100, handle: 0x5a0 });
    controlBanner.setWorkingWindow({ processId: 4242, handle: 0x9f0 });   // the pill's process
    expect(outlines[0].written).toEqual(['TARGET 1440 100']);
  });
});

describe('glow trace (CLAWD_INDICATOR_TRACE)', () => {
  const file = join(tmpdir(), `clawd-glow-trace-${process.pid}.jsonl`);
  const lines = () => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
  afterEach(() => { delete process.env.CLAWD_INDICATOR_TRACE; rmSync(file, { force: true }); });

  it('records spawn, ON, HIDE, OFF and exit, and the glow still gets every command', async () => {
    process.env.CLAWD_INDICATOR_TRACE = file;
    controlBanner.pin();
    controlBanner.foreground();
    const d = controlBanner.dodge(300, true);
    await vi.advanceTimersByTimeAsync(500);
    await d;
    vi.advanceTimersByTime(60_000);   // the tail ends: OFF
    glows[0].kill();
    const got = lines();
    expect(got[0]).toMatchObject({ ev: 'spawn', paused: false });
    expect(typeof got[0].t).toBe('number');
    const cmds = got.filter(l => l.ev === 'cmd').map(l => l.cmd);
    expect(cmds).toEqual(['ON', 'HIDE 300', 'OFF']);
    expect(got[got.length - 1]).toMatchObject({ ev: 'exit' });
    expect(glows[0].written).toEqual(cmds);
  });

  it('says so when the spawned glow is the paused one', () => {
    process.env.CLAWD_INDICATOR_TRACE = file;
    controlBanner.pin();
    controlBanner.showPaused({ id: 1, message: 'Sign in', since: 0 }, () => {});
    expect(lines().filter(l => l.ev === 'spawn').map(l => l.paused)).toEqual([false, true]);
  });

  it('writes nothing with the variable unset', () => {
    rmSync(file, { force: true });   // an earlier test's glow logs its exit when the banner resets
    controlBanner.pin();
    controlBanner.foreground();
    glows[0].kill();
    expect(existsSync(file)).toBe(false);
  });
});

describe('the pill\'s thread rolls up like a teleprompter and its text is heavier', () => {
  const ps = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'banner.ps1'), 'utf8');
  const threadLine = ps.slice(ps.indexOf('public class ThreadLine'), ps.indexOf("'@", ps.indexOf('public class ThreadLine')));

  it('a ThreadLine rolls on a timer that stops on the last row and is disposed', () => {
    expect(threadLine).toContain('Timer timer = new Timer()');
    expect(threadLine).toMatch(/RollPos\(\) >= rows\.Count - 1\) timer\.Stop\(\)/);
    expect(ps).toContain('double hold = Math.Max(1200, 60 * rows[i].Length);');   // in class PillText, which ThreadLine rolls by
    expect(threadLine).toMatch(/protected override void Dispose\(bool disposing\) \{\s*if \(disposing\) timer\.Dispose\(\);/);
  });

  it('a dimmed line rolls like any other: no line is cut to one row and "..." (2.6.0 cut every older line)', () => {
    expect(threadLine).not.toContain('if (Dim ||');
    expect(threadLine).toContain('if (Width <= 0 || W(g, t) + labelW <= Width)');
    expect(threadLine).toContain('one ? f | TextFormatFlags.EndEllipsis : f');
  });

  it('Set-Thread keeps the row of a line whose text is unchanged', () => {
    const fn = ps.slice(ps.indexOf('function Set-Thread'), ps.indexOf('$form.add_ActivityChanged'));
    expect(fn).toContain('$_.Text -ceq $txt');
    expect(fn).toContain('Select-Object -Last 3');
    expect(fn).toMatch(/foreach \(\$r in \$old\) \{ \$form\.Controls\.Remove\(\$r\); \$r\.Dispose\(\) \}/);
  });

  it('the status line is Bold and no text is drawn in a Regular-weight family', () => {
    expect(ps).toMatch(/\$activity\.Font = New-PxFont \$faceReg 13\.5 \(\[System\.Drawing\.FontStyle\]::Bold\)/);
    expect(ps).toContain('$faceText  = $faceSemi');
    expect(ps).not.toMatch(/New-PxFont \$faceReg [\d.]+\s*($|;|\})/m);
  });
});

describe('pill test-only stdin commands', () => {
  const ps = readFileSync(join(__dirname, '..', '..', 'scripts', 'banner.ps1'), 'utf8');
  it('MENUOPEN, MENUPICK, TESTLISTEN and TESTPROBE are honoured only under CLAWD_BANNER_TEST', () => {
    expect(ps).toContain('Environment.GetEnvironmentVariable("CLAWD_BANNER_TEST") == "1"');
    expect(ps).toMatch(/else if \(TestCommands && \(line == "MENUOPEN" \|\| line == "TESTLISTEN" \|\| line == "TESTPROBE" \|\| line\.StartsWith\("MENUPICK "\)\) && MenuCommand != null\)/);
  });
  it('the real parent never sends them', () => {
    const parent = readFileSync(join(__dirname, '..', 'core', 'banner.ts'), 'utf8');
    for (const c of ['MENUOPEN', 'MENUPICK', 'TESTLISTEN', 'TESTPROBE']) expect(parent).not.toContain(c);
  });
});

// The macOS pill speaks clawdcursor realtime's protocol as the Windows one does (banner.ps1 is the reference).
describe('the macOS pill: clawdcursor realtime', () => {
  const swift = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'mac', 'overlay.swift'), 'utf8');
  it('reads MIC, LEVEL, LINES and MENU on stdin; prints CHOOSE and LISTEN', () => {
    for (const p of ['line.hasPrefix("MIC ")', 'line.hasPrefix("LEVEL ")', 'line.hasPrefix("LINES ")', 'line.hasPrefix("MENU ")']) expect(swift).toContain(p);
    expect(swift).toContain('emit("CHOOSE " + id)');
    expect(swift).toMatch(/@objc func listenClicked\(_ sender: Any\?\) \{\s*emit\("LISTEN"\)\s*\}/);
  });
  it('each MIC state sets the same orb and text as Windows; idle is blank; dormant is dimmer', () => {
    expect(swift).toContain('orb.state = "breathing"\n            setActivity("")');
    expect(swift).toContain('setActivity("Listening")');
    expect(swift).toContain('orb.state = "searching"\n            setActivity("Transcribing\\u{2026}")');
    expect(swift).toContain('orb.strength = 0.45');
    expect(swift).toContain('let dormantText = "Dormant \\u{00B7} say \'hey realtime\'"');
    expect(swift).toContain('orb.glow = state == "listening"');
  });
  it('Stop prints BANNER_STOP and closes the pill only before realtime; a double-click copies, never stops, in realtime', () => {
    expect(swift).toMatch(/emit\("BANNER_STOP"\)\s*\n\s*if mic == nil \{ NSApp\.terminate\(nil\) \}/);
    const dbl = swift.slice(swift.indexOf('func doubleClicked('), swift.indexOf('// The right-click menu: the session'));
    expect(dbl).toMatch(/if mic == nil \{\s*emit\("BANNER_STOP"\)\s*\n\s*NSApp\.terminate\(nil\)\s*\n\s*return\s*\}/);
    expect(dbl).toContain('copyText(t, row: row)');
    expect(dbl).toContain('copyText(actText, row: nil)');
  });
  it('the pill keeps one size: 340 pt wide only while there is a thread, and the play button takes the Pause slot', () => {
    expect(swift).toContain('if rows > 0 && x < 340 {');
    expect(swift).toContain('listen.frame = hold.frame');
    expect(swift).toContain('let canListen = mic == "dormant" || mic == "idle"');
  });
  it('the menu is a native NSMenu with the Windows rules: ids validated, fix rows first, one level of children, checks, hints, disabled', () => {
    expect(swift).toContain('[a-z0-9:._-]{1,80}');
    expect(swift).toContain('if r.fix { fixed += group } else { rest += group }');
    expect(swift).toContain('item.state = r.checked ? .on : .off');
    expect(swift).toContain('item.isEnabled = !r.disabled');
    expect(swift).toContain('p.submenu = sub');
    expect(swift).toContain('menu.autoenablesItems = false');
  });
  it('the test-only commands are honoured only under CLAWD_BANNER_TEST=1', () => {
    expect(swift).toContain('let testCommands = ProcessInfo.processInfo.environment["CLAWD_BANNER_TEST"] == "1"');
    expect(swift).toContain('else if testCommands && (line == "MENUOPEN" || line == "TESTLISTEN" || line == "TESTPROBE" || line.hasPrefix("MENUPICK "))');
  });
  it('the orb has the realtime states: the globe, the ring, and the listening glow', () => {
    expect(swift).toContain('if state == "searching" {');
    expect(swift).toContain('if state == "breathing" {');
    expect(swift).toContain('drawRadialGradient');
  });
});
