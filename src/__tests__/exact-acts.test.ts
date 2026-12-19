/**
 * A by-name act lands only on an element named exactly as asked, in a single call and in a batch (core/exact-names.ts).
 *
 * Traced run, 2026-12-18: `invoke "Blue"`. Paint has no swatch of that name; the lookup took "Blue-gray" (its name starts
 * with "Blue"), reported success, and the steps after it drew and filled a shape with the wrong colour.
 *
 * The real tools and the real batch run here; the platform below them is a fake that keeps the adapters' contract
 * (windows.ts, mac-ax.ts, linux.ts): an act lands on an exact name only and otherwise answers the bridges' structured
 * miss; a value read takes the best match. The adapters, the CDP driver and the JXA script are checked on their own
 * below; the bridges run for real in the system tests (exact-acts.system.test.ts, linux-python-scripts.system.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@nut-tree-fork/nut-js', () => ({
  mouse: { config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn() },
  keyboard: { config: {}, type: vi.fn() },
  screen: { grab: vi.fn() },
  Button: { LEFT: 0 },
  Key: new Proxy({}, { get: (_t, p) => p }),
  Point: class { constructor(public x: number, public y: number) {} },
  Region: class { constructor(public left: number, public top: number, public width: number, public height: number) {} },
}));
vi.mock('sharp', () => ({ default: vi.fn() }));

/** What OCR reads on the fake screen. */
let ocrWords: Array<{ text: string; x: number; y: number; width: number; height: number; line: number }> = [];
vi.mock('../platform/ocr-engine', () => {
  class OcrEngine {
    isAvailable() { return true; }
    invalidateCache() {}
    async recognizeScreen() { return { elements: ocrWords, fullText: ocrWords.map(w => w.text).join(' '), durationMs: 1 }; }
    async recognizeRegion() { return { elements: [], fullText: '', durationMs: 1 }; }
  }
  return { OcrEngine, ocrEngine: () => new OcrEngine() };
});

const runCalls: Array<Record<string, unknown>> = [];
let bridgeReply: (payload: Record<string, unknown>) => unknown = () => ({});
vi.mock('../platform/ps-runner', () => ({
  psRunner: {
    run: (payload: Record<string, unknown>) => { runCalls.push(payload); return Promise.resolve(bridgeReply(payload)); },
    start: vi.fn(), stop: vi.fn(),
  },
}));

import { executeBatch, getBatchTools } from '../tools/batch';
import { getTool, getCompactTools } from '../tools/registry';
import { getSmartTools } from '../tools/smart';
import { getShortcutTools } from '../tools/shortcuts';
import { sameName } from '../core/exact-names';
import { classifyResult, partialMatchNames } from '../core/result-codes';
import { missText } from '../core/miss-text';
import { WindowsAdapter } from '../platform/windows';
import { createMacAx, type MacAxDeps } from '../platform/mac-ax';
import { CDPDriver } from '../platform/cdp-driver';
import { makeMockPlatform } from './helpers/mock-platform';
import { el, coll, runInvoke } from './helpers/jxa-harness';
import { matchWindows, selectionProblem } from '../platform/window-match';
import type { WindowInfo } from '../platform/types';
import type { ToolContext } from '../tools/types';

const lc = (s: unknown) => String(s ?? '').trim().toLowerCase();

/**
 * A window with these named elements, behind the adapter's contract: an act lands on the element named exactly that, and
 * with none answers the bridges' miss listing the first whose name starts with it; a value read takes that one.
 */
function fakeScreen(names: string[], controlType = 'ListItem') {
  const acted: string[] = [];
  const platform = makeMockPlatform();
  (platform as any).invokeElement = vi.fn(async (q: { name?: string; action?: string }) => {
    const action = q.action ?? 'click';
    const exact = names.find(n => lc(n) === lc(q.name));
    const part = names.find(n => lc(n).startsWith(lc(q.name)));
    const pick = exact ?? (action === 'get-value' ? part : undefined);
    if (pick) {
      if (action !== 'get-value') acted.push(`${action} ${pick}`);
      return { success: true, data: { ...(action === 'get-value' ? { value: `value of ${pick}`, readable: true } : {}),
        target: { name: pick, controlType, match: exact ? 'exact' : 'prefix' } } };
    }
    if (!part) return { success: false, data: { reason: 'not_found' } };
    return { success: false, data: { reason: 'ambiguous', inexact: true, candidates: [{ name: part, controlType, bounds: { x: 10, y: 20, width: 30, height: 30 } }] } };
  });
  (platform as any).findElements = vi.fn(async (q: { name?: string }) => names.filter(n => lc(n).includes(lc(q.name)))
    .map(n => ({ name: n, controlType: 'Edit', bounds: { x: 10, y: 20, width: 200, height: 30 } })));
  const mouseClick = vi.fn(async () => {});
  const keyPress = vi.fn(async () => {});
  const a11y = {
    getActiveWindow: vi.fn(async () => ({ processId: 42, processName: 'mspaint', title: 'Untitled - Paint', bounds: { x: 0, y: 0, width: 1920, height: 1080 } })),
    getWindows: vi.fn(async () => []), findElement: vi.fn(async () => []), getFocusedElement: vi.fn(async () => null), invalidateCache: vi.fn(),
  };
  const ctx = {
    desktop: { getScreenSize: () => ({ width: 1920, height: 1080 }), getDpiRatio: () => 1, mouseClick, keyPress },
    a11y, cdp: { isConnected: vi.fn(async () => false) }, platform,
    getMouseScaleFactor: () => 1, getScreenshotScaleFactor: () => 1, ensureInitialized: async () => {},
  } as unknown as ToolContext;
  return { ctx, acted, platform: platform as any, mouseClick, keyPress };
}

const invoke = (name: string) => ({ name: 'accessibility', arguments: { action: 'invoke', name } });
const batchTool = () => getBatchTools()[0];
const accessibility = () => getCompactTools().find(t => t.name === 'accessibility')!;
const smartClick = () => getSmartTools().find(t => t.name === 'smart_click')!;
/** A tool's own text, without the result line the compact surface appends. */
const body = (text: string) => text.split('\n[failed')[0];

beforeEach(() => { ocrWords = []; runCalls.length = 0; bridgeReply = () => ({}); });

describe('a single call whose name matches only partly does not act', () => {
  it('invoke "Blue" does not press "Blue-gray": the miss lists it, is AMBIGUOUS, and its next names the exact candidate', async () => {
    const { ctx, acted, mouseClick } = fakeScreen(['Blue-gray', 'Oval', 'Fill']);
    const r = await accessibility().handler({ action: 'invoke', name: 'Blue' }, ctx);
    expect(r.isError).toBe(true);
    expect(acted).toEqual([]);
    expect(mouseClick).not.toHaveBeenCalled();
    expect(r.text).toMatch(/no element is named exactly that: 1 element on screen only contains it, nothing was done/);
    expect(r.text).toContain('[ListItem] "Blue-gray"');
    expect(classifyResult(r.text, true, true, 'mcp')).toMatchObject({ code: 'AMBIGUOUS', next: 'the same call again with the exact name "Blue-gray"' });
    expect(partialMatchNames(r.text)).toEqual(['Blue-gray']);
  });

  it('an exact name is pressed, and so is one that differs only in case or spacing', async () => {
    const { ctx, acted } = fakeScreen(['Blue-gray', 'Oval', 'Fill']);
    for (const name of ['Blue-gray', '  blue-GRAY ', 'fill']) {
      const r = await accessibility().handler({ action: 'invoke', name }, ctx);
      expect(r.isError).toBeFalsy();
    }
    expect(acted).toEqual(['click Blue-gray', 'click Blue-gray', 'click Fill']);
  });

  it.each(['toggle', 'select', 'expand', 'collapse', 'focus'])('%s by a partial name is refused the same way', async (action) => {
    const { ctx, acted } = fakeScreen(['Dark mode']);
    const r = await accessibility().handler({ action, name: 'Dark' }, ctx);
    expect(r.isError).toBe(true);
    expect(acted).toEqual([]);
    expect(classifyResult(body(r.text), true, true, 'mcp')?.code).toBe('AMBIGUOUS');
    expect(partialMatchNames(body(r.text))).toEqual(['Dark mode']);
  });

  it('set_value by a partial name types nowhere: no direct set, no click on the partial match, no keys', async () => {
    const { ctx, acted, platform } = fakeScreen(['File name'], 'Edit');
    const r = await accessibility().handler({ action: 'set_value', name: 'File', value: 'a.txt' }, ctx);
    expect(acted).toEqual([]);
    for (const m of ['mouseClick', 'typeText', 'keyPress']) expect(platform[m]).not.toHaveBeenCalled();
    expect(r.text).toMatch(/^Set "File" failed: no element is named exactly that/);
    expect(classifyResult(body(r.text), true, true, 'mcp')?.code).toBe('AMBIGUOUS');
  });

  it('a read is not an act: get_value by a partial name still reads, alone and inside a batch', async () => {
    const { ctx } = fakeScreen(['File name'], 'Edit');
    const single = await accessibility().handler({ action: 'get_value', name: 'File' }, ctx);
    expect(single.isError).toBeFalsy();
    expect(single.text).toContain('value of File name');
    const r = await executeBatch([{ name: 'accessibility', arguments: { action: 'get_value', name: 'File' } }], ctx);
    expect(r.allDone).toBe(true);
    expect(r.steps[0].text).toContain('value of File name');
  });
});

describe('a batch step whose name matches only partly does not act', () => {
  it('halts before that step, keeps the earlier results, runs nothing after it, and names the closest element', async () => {
    const { ctx, acted } = fakeScreen(['Blue-gray', 'Oval', 'Fill']);
    const r = await executeBatch([invoke('Oval'), invoke('Blue'), invoke('Fill')], ctx);
    expect(acted).toEqual(['click Oval']);                       // "Blue-gray" was not pressed, and "Fill" never ran
    expect(r).toMatchObject({ total: 3, completed: 1, allDone: false, stoppedAt: 1 });
    expect(r.stopReason).toBe('step 2 (accessibility.invoke): no element is named exactly that; closest "Blue-gray". Nothing from step 2 on ran: re-send with the exact name.');
    expect(r.steps.map(s => s.status)).toEqual(['ok', 'error']);
    expect(r.steps[0].text).toContain('Invoked [ListItem] "Oval" via a11y');
    // The step's own text is the miss a direct call gives, with its result line: an existing code, not a new one.
    expect(r.steps[1].text).toMatch(/no element is named exactly that: 1 element on screen only contains it, nothing was done/);
    expect(r.steps[1].text).toContain('[ListItem] "Blue-gray"');
    expect(r.steps[1].text).toMatch(/\[failed · AMBIGUOUS · /);
  });

  it('the traced batch: step 1 is refused and none of its seven steps runs', async () => {
    const { ctx, acted, platform } = fakeScreen(['Blue-gray', 'Oval', 'Fill']);
    const r = await batchTool().handler({ steps: [
      invoke('Blue'), invoke('Oval'),
      { name: 'computer', arguments: { action: 'key_down', combo: 'shift' } },
      { name: 'computer', arguments: { action: 'drag', x: 300, y: 300, toX: 500, toY: 500 } },
      { name: 'computer', arguments: { action: 'key_up', combo: 'shift' } },
      invoke('Fill'),
      { name: 'computer', arguments: { action: 'click', x: 400, y: 400 } },
    ] }, ctx);
    expect(r.isError).toBe(true);
    expect(acted).toEqual([]);
    for (const m of ['keyDown', 'keyUp', 'mouseDrag', 'mouseClick']) expect(platform[m]).not.toHaveBeenCalled();
    expect(r.text.split('\n')[0]).toBe('batch: 0/7 completed, halted at step 1 — step 1 (accessibility.invoke): no element is named exactly that; closest "Blue-gray". Nothing from step 1 on ran: re-send with the exact name.');
    expect(r.steps).toHaveLength(1);
  });

  it('exact names run through the whole batch, case and spacing aside', async () => {
    const { ctx, acted } = fakeScreen(['Blue-gray', 'Oval', 'Fill']);
    const r = await executeBatch([invoke('Blue-gray'), invoke('  blue-GRAY '), invoke('fill')], ctx);
    expect(r.allDone).toBe(true);
    expect(acted).toEqual(['click Blue-gray', 'click Blue-gray', 'click Fill']);
    expect(r.stopReason).toBeUndefined();
  });

  it('a step that fails for another reason keeps the plain halt line', async () => {
    const { ctx } = fakeScreen(['Oval']);
    const r = await executeBatch([invoke('Nothing like it')], ctx);
    expect(r.stopReason).toBe('step 1 (accessibility.invoke) errored');
  });
});

describe('smart_click', () => {
  const smart = (target: string) => ({ name: 'accessibility', arguments: { action: 'smart_click', target, timeout: 1500 } });

  it('the one element that only contains the name is not pressed, by a single call or a batch step', async () => {
    const single = fakeScreen(['Blue-gray']);
    const r1 = await smartClick().handler({ target: 'Blue', timeout: 1500 }, single.ctx);
    expect(r1.isError).toBe(true);
    expect(single.acted).toEqual([]);
    expect(single.mouseClick).not.toHaveBeenCalled();
    expect(classifyResult(r1.text, true, true, 'mcp')?.code).toBe('AMBIGUOUS');
    expect(partialMatchNames(r1.text)).toEqual(['Blue-gray']);

    const batched = fakeScreen(['Blue-gray']);
    const r2 = await executeBatch([smart('Blue')], batched.ctx);
    expect(batched.acted).toEqual([]);
    expect(batched.mouseClick).not.toHaveBeenCalled();
    expect(r2.stopReason).toContain('no element is named exactly that; closest "Blue-gray"');
  });

  it('a trailing ellipsis aside: by name "Save As" presses "Save As…"; by OCR "Save As…" clicks the text "Save As"', async () => {
    const named = fakeScreen(['Save As…']);
    (named.platform.invokeElement as ReturnType<typeof vi.fn>).mockImplementation(async (q: { name?: string }) =>
      sameName(q.name, 'Save As…') ? { success: true, data: { target: { name: 'Save As…', controlType: 'MenuItem', match: 'exact' } } } : { success: false, data: { reason: 'not_found' } });
    expect((await smartClick().handler({ target: 'Save As', timeout: 1500 }, named.ctx)).isError).toBeFalsy();

    ocrWords = [{ text: 'Save', x: 100, y: 100, width: 40, height: 16, line: 0 }, { text: 'As', x: 146, y: 100, width: 18, height: 16, line: 0 }];
    const seen = fakeScreen([]);
    expect((await smartClick().handler({ target: 'Save As…', timeout: 1500 }, seen.ctx)).isError).toBeFalsy();
    expect(seen.mouseClick).toHaveBeenCalledTimes(1);
  });

  it('visible text that only partly matches the target is not clicked; the whole label is', async () => {
    ocrWords = [{ text: 'Download', x: 100, y: 100, width: 80, height: 16, line: 0 }];
    const partial = fakeScreen([]);
    const r = await smartClick().handler({ target: 'Downloads', timeout: 1500 }, partial.ctx);
    expect(partial.mouseClick).not.toHaveBeenCalled();
    expect(r.isError).toBe(true);
    expect(classifyResult(r.text, true, true, 'mcp')?.code).toBe('AMBIGUOUS');
    expect(partialMatchNames(r.text)).toEqual(['Download']);
    expect(r.text).not.toMatch(/click its position/);          // text read by OCR is listed without a place

    const step = await executeBatch([smart('Downloads')], fakeScreen([]).ctx);
    expect(step.stopReason).toContain('no element is named exactly that; closest "Download"');

    const whole = fakeScreen([]);
    const ok = await smartClick().handler({ target: 'download', timeout: 1500 }, whole.ctx);
    expect(ok.isError).toBeFalsy();
    expect(whole.mouseClick).toHaveBeenCalledTimes(1);
  });
});

describe('the rule in one place', () => {
  it('sameName: case, spacing, an access-key "&", a trailing colon and a shortcut suffix aside; never an empty name', () => {
    expect(sameName('File name:', '  file   NAME ')).toBe(true);
    expect(sameName('&Save', 'Save')).toBe(true);
    expect(sameName('Save\tCtrl+S', 'save')).toBe(true);
    // A trailing ellipsis is not part of a name, either way round: U+2026 and three dots.
    expect(sameName('Save As…', 'save as')).toBe(true);
    expect(sameName('Save As', 'Save As...')).toBe(true);
    expect(sameName('Options…:', 'options')).toBe(true);
    expect(sameName('…', '...')).toBe(false);                 // the ellipsis is the whole name: nothing is cut
    expect(sameName('Save As…', 'Save')).toBe(false);
    expect(sameName('Blue-gray', 'Blue')).toBe(false);
    expect(sameName('Save as', 'Save')).toBe(false);
    expect(sameName('', '')).toBe(false);
  });

  it('partialMatchNames reads only an inexact miss, and a real ambiguity keeps the generic next', () => {
    const inexact = `Invoke "Blue" missed — ${missText({ reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray', controlType: 'ListItem' }, { name: 'Blue "sky"', controlType: 'ListItem' }] })}`;
    expect(partialMatchNames(inexact)).toEqual(['Blue-gray', 'Blue "sky"']);
    const several = `Invoke "OK" missed — ${missText({ reason: 'ambiguous', candidates: [{ name: 'OK', controlType: 'Button' }, { name: 'OK', controlType: 'Button' }] })}`;
    expect(partialMatchNames(several)).toBeNull();
    expect(partialMatchNames('Invoked [Button] "OK" via a11y.')).toBeNull();
    expect(classifyResult(several, true, true, 'mcp')).toMatchObject({ code: 'AMBIGUOUS', next: expect.stringContaining('<its full name as listed>') });
    expect(classifyResult(inexact, true, true, 'mcp')?.next).toContain('the exact name "Blue-gray" or ');
  });

  it('the batch tool says so, and the tool is still described as halting on a step error', () => {
    const d = batchTool().description;
    expect(d).toMatch(/acts only on an EXACT name match/);
    expect(d).toMatch(/HALTS on the first/);
  });
});

describe('the adapters ask their bridge the same way for a single call and a batch step', () => {
  it('Windows: no flag travels; the bridge\'s miss comes back structured, and a nameless lookup takes only an exact name', async () => {
    const adapter = new WindowsAdapter();
    bridgeReply = (p) => p.cmd === 'deliver-to-window' ? { success: false, reason: 'no-control' }
      : { success: false, action: 'click', reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray', controlType: 'ControlType.ListItem' }] };
    const r = await adapter.invokeElement({ name: 'Blue', processId: 42 });
    expect(r).toMatchObject({ success: false, data: { reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray' }] } });
    expect(runCalls.filter(c => 'exact' in c)).toEqual([]);
    expect(runCalls.filter(c => c.cmd === 'deliver-to-window' || c.cmd === 'invoke-element').map(c => c.cmd)).toEqual(['deliver-to-window', 'invoke-element']);
  });

  it('macOS: the helper gets no --exact, and its miss is passed on', async () => {
    const calls: string[][] = [];
    const deps: MacAxDeps = {
      helper: () => '/fake/ax-helper', ensureHelper: vi.fn(), scriptsDir: '/fake/scripts/mac',
      exec: async (_file, args) => {
        if (args[0] === 'invoke') calls.push(args);
        return { stdout: JSON.stringify({ ok: true, success: false, action: 'click', reason: 'ambiguous', inexact: true, error: 'no element is named exactly that', candidates: [{ name: 'Blue-gray', controlType: 'AXButton' }] }) };
      },
    };
    const ax = createMacAx(deps);
    const saved = process.env.CLAWD_NO_MAC_AX;
    process.env.CLAWD_NO_MAC_AX = '0';   // the unit-test default keeps the helper off (tests/vitest.setup.ts)
    try {
      const r = await ax.invoke({ processId: 7, name: 'Blue', action: 'click' });
      expect(calls[0]).not.toContain('--exact');
      expect(r).toMatchObject({ success: false, data: { reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray' }] } });
    } finally {
      if (saved === undefined) delete process.env.CLAWD_NO_MAC_AX; else process.env.CLAWD_NO_MAC_AX = saved;
    }
  });

  it('macOS without the helper: invoke-element.jxa lists a name that only starts with the one asked for, presses the exact one, and still reads a value by a partial name', () => {
    const fixture = () => {
      const gray = el({ name: 'Blue-gray', role: 'AXButton' });
      const blue = el({ name: 'Indigo', role: 'AXButton' });
      const label = el({ name: 'Save As:', role: 'AXButton' });
      const win = el({ name: 'Paint', role: 'AXWindow' }, [gray, blue, label]);
      const proc = { windows: coll([win]), unixId: () => 4242, name: () => 'paint' };
      return { gray, label, Application: () => ({ processes: { where: () => [proc] }, includeStandardAdditions: false }) };
    };
    for (const action of ['click', 'focus', 'set-value', 'toggle', 'select', 'expand', 'collapse']) {
      const part = fixture();
      expect(runInvoke(part, ['-ProcessId', '4242', '-Name', 'Blue', '-Action', action, '-Value', 'x']), action)
        .toMatchObject({ success: false, reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray' }] });
      expect(part.gray.clicked).toBeUndefined();
    }

    const same = fixture();
    expect(runInvoke(same, ['-ProcessId', '4242', '-Name', 'blue-GRAY', '-Action', 'click']).success).toBe(true);
    expect(same.gray.clicked).toBe(true);

    // Nor is a trailing ellipsis.
    const dots = fixture();
    expect(runInvoke(dots, ['-ProcessId', '4242', '-Name', 'Save As…', '-Action', 'click']).success).toBe(true);
    expect(dots.label.clicked).toBe(true);

    // A label's trailing colon is not part of its name.
    const colon = fixture();
    expect(runInvoke(colon, ['-ProcessId', '4242', '-Name', 'Save As', '-Action', 'click']).success).toBe(true);
    expect(colon.label.clicked).toBe(true);

    const read = fixture();
    expect(runInvoke(read, ['-ProcessId', '4242', '-Name', 'Blue', '-Action', 'get-value'])).not.toMatchObject({ reason: 'ambiguous' });
  });
});

describe('browser click by text', () => {
  /** A frame whose evaluateHandle runs the real page function against `buttons` (as browser-act-fixes.test.ts). */
  function driverWith(buttons: string[]) {
    const clicked: string[] = [];
    const els = buttons.map(text => ({
      tagName: 'BUTTON', textContent: text, disabled: false,
      getAttribute: () => null, getClientRects: () => [{}], click: () => clicked.push(text),
    }));
    const frame: any = {
      url: () => 'https://app.example/', name: () => '', parent: null, parentFrame: () => null,
      evaluateHandle: async (fn: (a: unknown) => unknown, arg: unknown) => {
        const g: any = globalThis;
        g.document = { querySelectorAll: (sel: string) => (sel === 'button, [role="button"]' ? els : []) };
        g.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
        const out = fn(arg) as any;
        const isEl = els.includes(out);
        return { asElement: () => (isEl ? { evaluate: async (f: (e: unknown) => unknown) => f(out) } : null), jsonValue: async () => (isEl ? {} : out) };
      },
      getByRole: () => ({ count: async () => 0 }), getByText: () => ({ count: async () => 0 }),
      evaluate: async () => null,
    };
    const page: any = { mainFrame: () => frame, frames: () => [frame], url: () => 'https://app.example/', title: async () => 'App' };
    const d = new CDPDriver();
    d.attachToPage(page);
    return { d, clicked };
  }

  it('the one button that only starts with the text is listed, not clicked', async () => {
    const { d, clicked } = driverWith(['Save draft']);
    const r = await d.clickByText('Save');
    expect(clicked).toEqual([]);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/no element has exactly the text "Save", nothing was clicked/);
    expect(r.near).toEqual([{ name: 'Save draft', controlType: 'button' }]);
  });

  it('a trailing ellipsis is not part of the text: "Save As" clicks "Save As…", and "Save As..." clicks "Save As"', async () => {
    const one = driverWith(['Save', 'Save As…']);
    expect((await one.d.clickByText('save as')).success).toBe(true);
    expect(one.clicked).toEqual(['Save As…']);
    const two = driverWith(['Save As', 'Save As draft']);
    expect((await two.d.clickByText('Save As...')).success).toBe(true);
    expect(two.clicked).toEqual(['Save As']);
  });

  it('the exact text, case aside, is clicked', async () => {
    const { d, clicked } = driverWith(['Save draft', 'Save']);
    const r = await d.clickByText('save');
    expect(r.success).toBe(true);
    expect(clicked).toEqual(['Save']);
    expect(r.near).toBeUndefined();
  });

  it('the browser tool turns the list into the AMBIGUOUS miss that names the exact text', async () => {
    const { d, clicked } = driverWith(['Save draft']);
    const ctx = { ...fakeScreen([]).ctx, cdp: Object.assign(d, { attachOwn: async () => true, isConnected: async () => true }) } as unknown as ToolContext;
    const r = await getCompactTools().find(t => t.name === 'browser')!.handler({ action: 'click', text: 'Save' }, ctx);
    expect(clicked).toEqual([]);
    expect(r.isError).toBe(true);
    expect(classifyResult(r.text, true, true, 'mcp')).toMatchObject({ code: 'AMBIGUOUS', next: 'the same call again with the exact name "Save draft"' });
  });
});

describe('system shortcuts_run', () => {
  const run = (intent: string, ctx: ToolContext) => getShortcutTools().find(t => t.name === 'shortcuts_execute')!.handler({ intent, context: 'notepad' }, ctx);

  it('a listed intent runs; one letter off runs nothing and names the closest intent', async () => {
    const ok = fakeScreen([]);
    expect((await run('copy', ok.ctx)).isError).toBeFalsy();
    expect(ok.keyPress).toHaveBeenCalledTimes(1);

    const near = fakeScreen([]);
    const r = await run('copyy', near.ctx);
    expect(r.isError).toBe(true);
    expect(near.keyPress).not.toHaveBeenCalled();
    expect(r.text).toMatch(/nothing was pressed\. Did you mean "copy"/);
  });
});

describe('window titles stay fuzzy', () => {
  const win = (title: string, processName: string, handle: number): WindowInfo =>
    ({ title, processName, processId: handle, handle, bounds: { x: 0, y: 0, width: 100, height: 100 }, isMinimized: false });
  const PAINT = win('Untitled - Paint', 'mspaint', 1);
  const DOC = win('Paint tips - Notepad', 'notepad', 2);

  it('a title is matched by a part of it; a wrong-window act is stopped by the one-match rule, not by the title', () => {
    expect(matchWindows([PAINT, DOC], { title: 'untitled' })).toEqual([PAINT]);
    // Two windows hold the word: a close or minimize is refused with both listed (window-act-one-window.test.ts).
    const two = matchWindows([PAINT, DOC], { title: 'Paint' });
    expect(two).toEqual([PAINT, DOC]);
    expect(selectionProblem({ title: 'Paint' }, two)).toContain('2 windows match title "Paint"');
    // Every given field must match, so a process name narrows it to one.
    expect(matchWindows([PAINT, DOC], { title: 'Paint', processName: 'mspaint' })).toEqual([PAINT]);
  });
});

describe('every by-name action of the accessibility tool is decided', () => {
  // A new action that resolves a name must be added to one of the two lists, on purpose.
  const EXACT_ACTS = ['invoke', 'focus', 'set_value', 'expand', 'collapse', 'toggle', 'select', 'smart_click', 'smart_type'];
  const READS = ['read_tree', 'find', 'get_element', 'focused', 'get_value', 'state', 'list_children', 'wait_for', 'compile_ui', 'find_button', 'find_field', 'smart_read'];
  it('acts are exact, reads stay fuzzy', () => {
    const actions = (getCompactTools().find(t => t.name === 'accessibility')!.parameters.action.enum ?? []).slice().sort();
    expect(actions).toEqual([...EXACT_ACTS, ...READS].sort());
    expect(getTool('invoke_element')).toBeDefined();
  });
});
