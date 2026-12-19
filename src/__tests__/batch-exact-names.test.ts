/**
 * Inside a batch, a by-name act lands only on an element named exactly as asked (core/exact-names.ts).
 *
 * Traced run, 2026-12-18: one batch began with `invoke "Blue"`. Paint has no swatch of that name; the lookup took
 * "Blue-gray" (its name starts with "Blue"), and the six steps after it drew and filled a shape with the wrong colour. A
 * single call may do that, because its result says what it matched before the next call. A batch step may not.
 *
 * The real tools and the real batch run here; the platform below them is a fake that keeps the adapters' contract
 * (windows.ts, mac-ax.ts, linux.ts): it acts on a partial match unless the call is exact-only, and then answers the
 * bridges' structured miss. The adapters, the CDP driver and the JXA script are checked on their own below; the bridges
 * run for real in the system tests.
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
import { exactNamesOnly, exactFor, noteInexactMiss, sameName, withExactNames } from '../core/exact-names';
import { classifyResult } from '../core/result-codes';
import { WindowsAdapter } from '../platform/windows';
import { createMacAx, type MacAxDeps } from '../platform/mac-ax';
import { CDPDriver } from '../platform/cdp-driver';
import { makeMockPlatform } from './helpers/mock-platform';
import { el, coll, runInvoke } from './helpers/jxa-harness';
import type { ToolContext } from '../tools/types';

const lc = (s: unknown) => String(s ?? '').trim().toLowerCase();

/**
 * A window with these named elements, behind the adapter's contract: exact first, else the first whose name starts with
 * the one asked for; an exact-only call (a step of a batch) acts on no partial match and answers the bridges' miss.
 */
function fakeScreen(names: string[], controlType = 'ListItem') {
  const acted: string[] = [];
  const platform = makeMockPlatform();
  (platform as any).invokeElement = vi.fn(async (q: { name?: string; action?: string }) => {
    const action = q.action ?? 'click';
    const exact = names.find(n => lc(n) === lc(q.name));
    const part = names.find(n => lc(n).startsWith(lc(q.name)));
    const pick = exact ?? (exactFor(action) ? undefined : part);
    if (pick) {
      if (action !== 'get-value') acted.push(`${action} ${pick}`);
      return { success: true, data: { ...(action === 'get-value' ? { value: `value of ${pick}`, readable: true } : {}),
        target: { name: pick, controlType, match: exact ? 'exact' : 'prefix' } } };
    }
    if (!part) return { success: false, data: { reason: 'not_found' } };
    const data = { reason: 'ambiguous', inexact: true, candidates: [{ name: part, controlType, bounds: { x: 10, y: 20, width: 30, height: 30 } }] };
    noteInexactMiss(q.name, data);
    return { success: false, data };
  });
  (platform as any).findElements = vi.fn(async (q: { name?: string }) => names.filter(n => lc(n).includes(lc(q.name)))
    .map(n => ({ name: n, controlType: 'Edit', bounds: { x: 10, y: 20, width: 200, height: 30 } })));
  const mouseClick = vi.fn(async () => {});
  const a11y = {
    getActiveWindow: vi.fn(async () => ({ processId: 42, processName: 'mspaint', title: 'Untitled - Paint', bounds: { x: 0, y: 0, width: 1920, height: 1080 } })),
    getWindows: vi.fn(async () => []), findElement: vi.fn(async () => []), getFocusedElement: vi.fn(async () => null), invalidateCache: vi.fn(),
  };
  const ctx = {
    desktop: { getScreenSize: () => ({ width: 1920, height: 1080 }), getDpiRatio: () => 1, mouseClick },
    a11y, cdp: { isConnected: vi.fn(async () => false) }, platform,
    getMouseScaleFactor: () => 1, getScreenshotScaleFactor: () => 1, ensureInitialized: async () => {},
  } as unknown as ToolContext;
  return { ctx, acted, platform: platform as any, mouseClick };
}

const invoke = (name: string) => ({ name: 'accessibility', arguments: { action: 'invoke', name } });
const batchTool = () => getBatchTools()[0];

beforeEach(() => { ocrWords = []; runCalls.length = 0; bridgeReply = () => ({}); });

describe('a batch step whose name matches only partly does not act', () => {
  it('halts before that step, keeps the earlier results, runs nothing after it, and names the closest element', async () => {
    const { ctx, acted } = fakeScreen(['Blue-gray', 'Oval', 'Fill']);
    const r = await executeBatch([invoke('Oval'), invoke('Blue'), invoke('Fill')], ctx);
    expect(acted).toEqual(['click Oval']);                       // "Blue-gray" was not pressed, and "Fill" never ran
    expect(r).toMatchObject({ total: 3, completed: 1, allDone: false, stoppedAt: 1 });
    expect(r.stopReason).toBe('step 2 (accessibility.invoke): no element named exactly "Blue"; closest "Blue-gray". Nothing from step 2 on ran: re-send with the exact name.');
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
    expect(r.text.split('\n')[0]).toBe('batch: 0/7 completed, halted at step 1 — step 1 (accessibility.invoke): no element named exactly "Blue"; closest "Blue-gray". Nothing from step 1 on ran: re-send with the exact name.');
    expect(r.steps).toHaveLength(1);
  });

  it('an exact name runs, and so does one that differs only in case or spacing', async () => {
    const { ctx, acted } = fakeScreen(['Blue-gray', 'Oval', 'Fill']);
    const r = await executeBatch([invoke('Blue-gray'), invoke('  blue-GRAY '), invoke('fill')], ctx);
    expect(r.allDone).toBe(true);
    expect(acted).toEqual(['click Blue-gray', 'click Blue-gray', 'click Fill']);
    expect(r.stopReason).toBeUndefined();
  });

  it('a single call stays fuzzy: it presses "Blue-gray" and says how the name matched', async () => {
    const { ctx, acted } = fakeScreen(['Blue-gray', 'Oval', 'Fill']);
    const compound = getCompactTools().find(t => t.name === 'accessibility')!;
    const r = await compound.handler({ action: 'invoke', name: 'Blue' }, ctx);
    expect(r.isError).toBeFalsy();
    expect(acted).toEqual(['click Blue-gray']);
    expect(r.text).toContain('Invoked [ListItem] "Blue-gray" (its name starts with "Blue") via a11y.');
  });

  it.each(['toggle', 'select', 'expand', 'collapse', 'focus'])('%s by a partial name is refused the same way', async (action) => {
    const { ctx, acted } = fakeScreen(['Dark mode']);
    const r = await executeBatch([{ name: 'accessibility', arguments: { action, name: 'Dark' } }, invoke('Dark mode')], ctx);
    expect(acted).toEqual([]);
    expect(r.completed).toBe(0);
    expect(r.stopReason).toContain('no element named exactly "Dark"; closest "Dark mode". Nothing from step 1 on ran');
  });

  it('set_value by a partial name types nowhere: no direct set, no click on the partial match, no keys', async () => {
    const { ctx, acted, platform } = fakeScreen(['File name'], 'Edit');
    const r = await executeBatch([{ name: 'accessibility', arguments: { action: 'set_value', name: 'File', value: 'a.txt' } }], ctx);
    expect(acted).toEqual([]);
    for (const m of ['mouseClick', 'typeText', 'keyPress']) expect(platform[m]).not.toHaveBeenCalled();
    expect(r.stopReason).toContain('no element named exactly "File"; closest "File name"');
    expect(r.steps[0].text).toMatch(/^Set "File" failed: no element is named exactly that/);
    expect(classifyResult(r.steps[0].text.split('\n[failed')[0], true, true, 'mcp')?.code).toBe('AMBIGUOUS');
  });

  it('a read is not an act: get_value by a partial name still reads inside a batch', async () => {
    const { ctx } = fakeScreen(['File name'], 'Edit');
    const r = await executeBatch([{ name: 'accessibility', arguments: { action: 'get_value', name: 'File' } }], ctx);
    expect(r.allDone).toBe(true);
    expect(r.steps[0].text).toContain('value of File name');
  });
});

describe('smart_click inside a batch', () => {
  const smart = (target: string) => ({ name: 'accessibility', arguments: { action: 'smart_click', target, timeout: 1500 } });

  it('the one element that only contains the name is pressed by a single call, and not by a batch step', async () => {
    const single = fakeScreen(['Blue-gray']);
    const r1 = await getSmartTools().find(t => t.name === 'smart_click')!.handler({ target: 'Blue', timeout: 1500 }, single.ctx);
    expect(r1.isError).toBeFalsy();
    expect(single.acted).toEqual(['click Blue-gray']);

    const batched = fakeScreen(['Blue-gray']);
    const r2 = await executeBatch([smart('Blue')], batched.ctx);
    expect(batched.acted).toEqual([]);
    expect(batched.mouseClick).not.toHaveBeenCalled();
    expect(r2.stopReason).toContain('no element named exactly "Blue"; closest "Blue-gray"');
  });

  it('visible text that only partly matches the target is not clicked; the whole label is', async () => {
    ocrWords = [{ text: 'Download', x: 100, y: 100, width: 80, height: 16, line: 0 }];
    const partial = fakeScreen([]);
    const r = await executeBatch([smart('Downloads')], partial.ctx);
    expect(partial.mouseClick).not.toHaveBeenCalled();
    expect(r.stopReason).toContain('no element named exactly "Downloads"; closest "Download"');

    const whole = fakeScreen([]);
    const ok = await executeBatch([smart('download')], whole.ctx);
    expect(ok.allDone).toBe(true);
    expect(whole.mouseClick).toHaveBeenCalledTimes(1);
  });

  it('outside a batch the same partial label is still clicked', async () => {
    ocrWords = [{ text: 'Download', x: 100, y: 100, width: 80, height: 16, line: 0 }];
    const { ctx, mouseClick } = fakeScreen([]);
    const r = await getSmartTools().find(t => t.name === 'smart_click')!.handler({ target: 'Downloads', timeout: 1500 }, ctx);
    expect(r.isError).toBeFalsy();
    expect(mouseClick).toHaveBeenCalledTimes(1);
  });
});

describe('the exact-only scope', () => {
  it('is on only inside withExactNames, per call chain, and never for a value read', async () => {
    expect(exactNamesOnly()).toBe(false);
    const seen = await withExactNames(async () => { await Promise.resolve(); return [exactNamesOnly(), exactFor('click'), exactFor('set-value'), exactFor('get-value')]; });
    expect(seen.result).toEqual([true, true, true, false]);
    expect(seen.miss).toBeUndefined();
    expect(exactNamesOnly()).toBe(false);
  });

  it('keeps the first partial match of the step, from the structured miss only', async () => {
    const r = await withExactNames(async () => {
      noteInexactMiss('Blue', { reason: 'not_found' });
      noteInexactMiss('Blue', { reason: 'ambiguous', candidates: [{ name: 'Blue' }, { name: 'Blue' }] });   // a real ambiguity: not partial
      noteInexactMiss('Blue', { reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray' }, { name: 'Blue  green' }, { name: 'Blue-gray' }] });
      noteInexactMiss('Red', { reason: 'ambiguous', inexact: true, candidates: [{ name: 'Red-orange' }] });
    });
    expect(r.miss).toEqual({ asked: 'Blue', closest: ['Blue-gray', 'Blue green'] });
  });

  it('sameName: case, spacing, an access-key "&" and a trailing colon aside; never an empty name', () => {
    expect(sameName('File name:', '  file   NAME ')).toBe(true);
    expect(sameName('&Save', 'Save')).toBe(true);
    expect(sameName('Blue-gray', 'Blue')).toBe(false);
    expect(sameName('', '')).toBe(false);
  });

  it('the batch tool says so, and the tool is still described as halting on a step error', () => {
    const d = batchTool().description;
    expect(d).toMatch(/acts only on an EXACT name match/);
    expect(d).toMatch(/HALTS on the first/);
  });
});

describe('the adapters pass the rule to their bridge as a flag', () => {
  it('Windows: invoke-element and the window-message rung carry exact:true inside a batch step, and never otherwise', async () => {
    const adapter = new WindowsAdapter();
    bridgeReply = (p) => p.cmd === 'deliver-to-window' ? { success: false, reason: 'no-control' }
      : p.exact ? { success: false, action: 'click', reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray', controlType: 'ControlType.ListItem' }] }
      : { success: true, action: 'click', target: { name: 'Blue-gray', controlType: 'ControlType.ListItem', match: 'prefix' } };

    const single = await adapter.invokeElement({ name: 'Blue', processId: 42 });
    expect(single.success).toBe(true);
    expect(runCalls.filter(c => 'exact' in c)).toEqual([]);
    const byName = () => runCalls.filter(c => c.cmd === 'deliver-to-window' || c.cmd === 'invoke-element').map(c => [c.cmd, c.exact]);

    runCalls.length = 0;
    const step = await withExactNames(() => adapter.invokeElement({ name: 'Blue', processId: 42 }));
    expect(step.result).toMatchObject({ success: false, data: { reason: 'ambiguous', inexact: true } });
    expect(step.miss).toEqual({ asked: 'Blue', closest: ['Blue-gray'] });
    expect(byName()).toEqual([['deliver-to-window', true], ['invoke-element', true]]);

    runCalls.length = 0;
    await withExactNames(() => adapter.invokeElement({ name: 'Blue', processId: 42, action: 'get-value' }));
    expect(byName()).toEqual([['invoke-element', undefined]]);
  });

  it('macOS: the helper gets --exact 1 inside a batch step (not for a value read), and its miss is noted', async () => {
    const calls: string[][] = [];
    const deps: MacAxDeps = {
      helper: () => '/fake/ax-helper', ensureHelper: vi.fn(), scriptsDir: '/fake/scripts/mac',
      exec: async (_file, args) => {
        if (args[0] === 'invoke') calls.push(args);
        return { stdout: JSON.stringify(args.includes('--exact')
          ? { ok: true, success: false, action: 'click', reason: 'ambiguous', inexact: true, error: 'no element is named exactly that', candidates: [{ name: 'Blue-gray', controlType: 'AXButton' }] }
          : { ok: true, success: true, action: 'click', target: { name: 'Blue-gray', controlType: 'AXButton', match: 'prefix' } }) };
      },
    };
    const ax = createMacAx(deps);
    const saved = process.env.CLAWD_NO_MAC_AX;
    process.env.CLAWD_NO_MAC_AX = '0';   // the unit-test default keeps the helper off (tests/vitest.setup.ts)
    try {
      expect((await ax.invoke({ processId: 7, name: 'Blue', action: 'click' })).success).toBe(true);
      expect(calls[0]).not.toContain('--exact');

      const step = await withExactNames(() => ax.invoke({ processId: 7, name: 'Blue', action: 'click' }));
      expect(calls[1][calls[1].indexOf('--exact') + 1]).toBe('1');
      expect(step.result.success).toBe(false);
      expect(step.miss).toEqual({ asked: 'Blue', closest: ['Blue-gray'] });

      await withExactNames(() => ax.invoke({ processId: 7, name: 'Blue', action: 'get-value' }));
      expect(calls[2]).not.toContain('--exact');
    } finally {
      if (saved === undefined) delete process.env.CLAWD_NO_MAC_AX; else process.env.CLAWD_NO_MAC_AX = saved;
    }
  });

  it('macOS without the helper: invoke-element.jxa -Exact lists a name that only starts with the one asked for, and presses the exact one', () => {
    const fixture = () => {
      const gray = el({ name: 'Blue-gray', role: 'AXButton' });
      const blue = el({ name: 'Indigo', role: 'AXButton' });
      const win = el({ name: 'Paint', role: 'AXWindow' }, [gray, blue]);
      const proc = { windows: coll([win]), unixId: () => 4242, name: () => 'paint' };
      return { gray, Application: () => ({ processes: { where: () => [proc] }, includeStandardAdditions: false }) };
    };
    const fuzzy = fixture();
    expect(runInvoke(fuzzy, ['-ProcessId', '4242', '-Name', 'Blue', '-Action', 'click']).success).toBe(true);
    expect(fuzzy.gray.clicked).toBe(true);

    const exact = fixture();
    expect(runInvoke(exact, ['-ProcessId', '4242', '-Name', 'Blue', '-Action', 'click', '-Exact']))
      .toMatchObject({ success: false, reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray' }] });
    expect(exact.gray.clicked).toBeUndefined();

    const same = fixture();
    expect(runInvoke(same, ['-ProcessId', '4242', '-Name', 'blue-GRAY', '-Action', 'click', '-Exact']).success).toBe(true);
    expect(same.gray.clicked).toBe(true);
  });
});

describe('browser click by text inside a batch', () => {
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

  it('a single call clicks the one button that starts with the text; a batch step lists it and clicks nothing', async () => {
    const single = driverWith(['Save draft']);
    expect((await single.d.clickByText('Save')).success).toBe(true);
    expect(single.clicked).toEqual(['Save draft']);

    const batched = driverWith(['Save draft']);
    const step = await withExactNames(() => batched.d.clickByText('Save'));
    expect(batched.clicked).toEqual([]);
    expect(step.result.success).toBe(false);
    expect(step.result.error).toMatch(/no element has exactly the text "Save", nothing was clicked/);
    expect(step.miss?.asked).toBe('Save');
    expect(step.miss?.closest[0]).toContain('Save draft');
  });

  it('the exact text, case aside, is clicked inside a batch step', async () => {
    const { d, clicked } = driverWith(['Save draft', 'Save']);
    const step = await withExactNames(() => d.clickByText('save'));
    expect(step.result.success).toBe(true);
    expect(clicked).toEqual(['Save']);
    expect(step.miss).toBeUndefined();
  });
});

describe('every by-name action of the accessibility tool is decided', () => {
  // A new action that resolves a name must be added to one of the two lists, on purpose.
  const EXACT_IN_A_BATCH = ['invoke', 'focus', 'set_value', 'expand', 'collapse', 'toggle', 'select', 'smart_click', 'smart_type'];
  const READS = ['read_tree', 'find', 'get_element', 'focused', 'get_value', 'state', 'list_children', 'wait_for', 'compile_ui', 'find_button', 'find_field', 'smart_read'];
  it('acts are exact inside a batch, reads stay fuzzy', () => {
    const actions = (getCompactTools().find(t => t.name === 'accessibility')!.parameters.action.enum ?? []).slice().sort();
    expect(actions).toEqual([...EXACT_IN_A_BATCH, ...READS].sort());
    expect(getTool('invoke_element')).toBeDefined();
  });
});
