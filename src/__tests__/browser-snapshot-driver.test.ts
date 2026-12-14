/**
 * The CDP driver's snapshot and ref acts on a fake Playwright page (no browser): a snapshot holds a handle per element; a
 * slice reuses the snapshot and never walks the page again; a new snapshot, a navigate, a tab switch or an attach let the
 * old refs go; a stale ref is refused before any act reaches the element. The tools on top: a stale ref is STALE_REF, a ref
 * with a selector is refused, and select_option by ref alone passes the compact tool's required check.
 * The real browser (iframes, out-of-process iframes, redaction in the page) is cdp-snapshot-refs.system.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { CDPDriver } from '../platform/cdp-driver';
import { classifyResult } from '../core/result-codes';
import { getCdpTools } from '../tools/cdp';
import { buildUnifiedTools } from '../tools/projected/tools';
import { getCompactTools } from '../tools/compact';
import type { SnapRow } from '../platform/cdp-snapshot';

/** A fake element handle: `evaluate` runs the page function on a tiny element; acts are recorded. */
function fakeEl(tag: string, extra: Record<string, unknown> = {}) {
  const el = {
    calls: [] as string[], connected: true, disposed: false, value: '',
    text: (extra.text as string) ?? '',
    node: () => ({ isConnected: el.connected, tagName: tag, type: extra.type ?? '', value: el.value, checked: extra.checked,
      getAttribute: (a: string) => (a === 'aria-label' ? (extra.label as string) ?? null : null), textContent: el.text, innerText: el.text,
      hasAttribute: (a: string) => a === 'aria-label' && extra.label !== undefined,
      matches: () => tag === 'INPUT', selectedOptions: [], isContentEditable: false,
      options: ((extra.options as string[]) ?? []).map(o => ({ label: o, text: o })) }),
    async evaluate(fn: (n: unknown, a?: unknown) => unknown, arg?: unknown) { return fn(el.node(), arg); },
    async click() { el.calls.push('click'); },
    async fill(t: string) { el.calls.push(`fill ${t}`); el.value = t; },
    async hover() { el.calls.push('hover'); },
    async press(k: string) { el.calls.push(`press ${k}`); },
    async scrollIntoViewIfNeeded() { el.calls.push('scroll'); },
    async selectOption(v: unknown) {
      const opts = extra.options as string[] | undefined;
      const want = typeof v === 'string' ? v : (v as { label: string }).label;
      if (opts && !opts.includes(want)) throw new Error(`elementHandle.selectOption: no option ${want}`);
      el.calls.push(`select ${want}`);
      return [want];
    },
    async setChecked(on: boolean) { el.calls.push(`check ${on}`); },
    async $() { return null; },
    async dispose() { el.disposed = true; },
  };
  return el;
}
type El = ReturnType<typeof fakeEl>;

function fakeFrame(url: string, items: Array<{ row: Partial<SnapRow> & { role: string }; el: El }>, delayMs = 0) {
  const f = {
    walks: 0, detached: false,
    url: () => url, name: () => '', parentFrame: () => null, isDetached: () => f.detached,
    async evaluateHandle() {
      f.walks++;
      if (delayMs) await new Promise(r => setTimeout(r, delayMs));
      const rows = items.map(i => ({ name: '', flags: [], parent: -1, ...i.row }));
      return {
        evaluate: async (fn: (o: unknown) => unknown) => fn({ rows, truncated: false }),
        getProperty: async () => ({
          getProperties: async () => new Map<string, unknown>([
            ...items.map((i, n) => [String(n), { asElement: () => i.el, dispose: async () => {} }] as [string, unknown]),
            ['length', { asElement: () => null, dispose: async () => {} }],
          ]),
          dispose: async () => {},
        }),
        dispose: async () => {},
      };
    },
    async evaluate() { return true; },
    frameElement: async () => ({ evaluate: async () => true, getAttribute: async () => null, boundingBox: async () => null }),
  };
  return f;
}

function setup() {
  const field = fakeEl('INPUT', { type: 'text' });
  const send = fakeEl('BUTTON', { text: 'Send' });
  const main = fakeFrame('https://app.example/q', [
    { row: { role: 'textbox', ctx: 'What is 7 × 6?' }, el: field },
    { row: { role: 'button', name: 'Send' }, el: send },
  ]);
  const page = {
    _url: 'https://app.example/q',
    mainFrame: () => main, frames: () => [main], url: () => page._url, title: async () => 'Quiz', isClosed: () => false,
    goto: async (u: string) => { page._url = u; }, bringToFront: async () => {},
  };
  const d = new CDPDriver();
  d.attachToPage(page as never);
  return { d, page, main, field, send };
}
const refOn = (text: string, needle: string) => /\[(e\d+)\]/.exec(text.split('\n').find(l => l.includes(needle))!)![1];

describe('driver: snapshot and refs', () => {
  it('a snapshot lists the elements with refs; a slice reuses it; a new one numbers on and lets go of the old handles', async () => {
    const { d, main, field } = setup();
    const a = await d.snapshot();
    expect(a.text).toContain('textbox [e1] ctx:"What is 7 × 6?"');
    expect(a.text).toContain('button "Send" [e2]');
    const sliced = await d.snapshot({ offset: 1 });
    expect(sliced.text).toContain('Browser snapshot #1 ');
    expect(sliced.text).toContain('Lines 2-2 of 2.');
    const scoped = await d.snapshot({ scopeRef: 'e2' });
    expect(scoped.text).toContain('under e2.');
    expect(main.walks).toBe(1);   // neither walked the page again
    expect((await d.refAct('e1', 'fill', '42')).success).toBe(true);   // refs still act after slicing

    const b = await d.snapshot();
    expect(main.walks).toBe(2);
    expect(b.text).toContain('Browser snapshot #2 ');
    expect(b.text).toContain('textbox [e3]');
    expect(field.disposed).toBe(true);
  });

  it('a navigate, a tab switch or an attach lets the refs go', async () => {
    for (const leave of ['navigate', 'switchTab', 'attach'] as const) {
      const { d, page } = setup();
      await d.snapshot();
      if (leave === 'navigate') await d.navigate('https://app.example/q');   // even to the same URL
      if (leave === 'attach') d.attachToPage(page as never);
      if (leave === 'switchTab') {
        (d as unknown as { browser: unknown }).browser = { contexts: () => [{ pages: () => [page] }] };
        expect(await d.switchTab('app.example')).toBe(true);
      }
      const r = await d.refAct('e1', 'click');
      expect(r.success, leave).toBe(false);
      expect(r.error).toMatch(/^browser ref e1 rejected: .* after snapshot #1\. Nothing was done/);
    }
  });

  it('a stale ref is refused before any act reaches the element', async () => {
    const { d, page, field, send } = setup();
    await d.snapshot();
    send.connected = false;
    const gone = await d.refAct('e2', 'click');
    expect(gone.error).toMatch(/^browser ref e2 rejected: the element is gone/);
    expect(send.calls).toEqual([]);
    page._url = 'https://app.example/q#q2';
    const moved = await d.refAct('e1', 'fill', 'x');
    expect(moved.error).toMatch(/rejected: the page navigated since the snapshot/);
    expect(field.calls).toEqual([]);
  });

  it('acts by ref: fill reads back, press and hover go to the element, select is refused on a non-select', async () => {
    const { d, field, send } = setup();
    await d.snapshot();
    const typed = await d.refAct('e1', 'fill', '42');
    expect(typed).toMatchObject({ success: true, method: 'playwright.fill', target: { ref: 'e1', role: 'textbox', name: '' } });
    expect(await typed.read?.()).toEqual({ value: '42', readable: true });
    await d.refAct('e1', 'press', 'Enter');
    await d.refAct('e2', 'hover');
    expect(field.calls).toEqual(['fill 42', 'press Enter']);
    expect(send.calls).toEqual(['hover']);
    const sel = await d.refAct('e2', 'select', 'x');
    expect(sel.error).toMatch(/^e2 is a button, not a <select>; nothing was selected/);
    expect(await d.refName('e2')).toEqual(['Send', expect.stringContaining('Send')]);
    expect(await d.refName('e99')).toEqual([]);
  });
});

describe('driver: review fixes', () => {
  /** A page with a main frame and iframes whose walks take `delays` ms each. */
  function framed(delays: number[]) {
    const kids = delays.map((ms, i) => {
      const el = fakeEl('BUTTON', { text: `Ad ${i}` });
      return { el, f: fakeFrame(`https://ads${i}.example/`, [{ row: { role: 'button', name: `Ad ${i}` }, el }], ms) };
    });
    const main = fakeFrame('https://app.example/', [{ row: { role: 'button', name: 'Go' }, el: fakeEl('BUTTON', { text: 'Go' }) }]);
    for (const k of kids) (k.f as unknown as { parentFrame: () => unknown }).parentFrame = () => main;
    const page = { mainFrame: () => main, frames: () => [main, ...kids.map(k => k.f)], url: () => 'https://app.example/', title: async () => 'T', isClosed: () => false };
    const d = new CDPDriver();
    d.attachToPage(page as never);
    return { d, kids };
  }

  it('iframes are walked at once: slow ones cost one wait, not one each; a walk that answers too late lets go of its handles', async () => {
    const { d, kids } = framed([1000, 1000, 1000, 3400, 3400]);
    const t0 = Date.now();
    const s = await d.snapshot();
    const took = Date.now() - t0;
    expect(took).toBeLessThan(6000);   // one after another: 3 × 1 s + 2 × 3 s = 9 s
    expect(s.text).toContain('button "Ad 0"');
    expect(s.text).toContain('button "Ad 2"');
    expect(s.text).toMatch(/2 iframes did not answer in time and are not listed: "https:\/\/ads3\.example", "https:\/\/ads4\.example"/);
    await new Promise(r => setTimeout(r, 900));
    expect(kids[3].el.disposed && kids[4].el.disposed).toBe(true);
    expect(kids[0].el.disposed).toBe(false);   // held by the snapshot
  }, 10_000);

  it('select by ref with no such option lists every option, past the 8 the snapshot line shows; the code is NOT_FOUND', async () => {
    const units = Array.from({ length: 25 }, (_, i) => `unit ${i + 1}`);
    const sel = fakeEl('SELECT', { options: units });
    const main = fakeFrame('https://app.example/', [{ row: { role: 'combobox', options: 'unit 1|…|+17' }, el: sel }]);
    const page = { mainFrame: () => main, frames: () => [main], url: () => 'https://app.example/', title: async () => 'T', isClosed: () => false };
    const d = new CDPDriver();
    d.attachToPage(page as never);
    await d.snapshot();
    const r = await d.refAct('e1', 'select', 'kg');
    expect(r.error).toMatch(/^e1 has no option "kg" \(by value or label\); nothing was selected\. Its options: "unit 1", "unit 2", .*"unit 25"$/);
    expect(classifyResult(r.error!, true, true)?.code).toBe('NOT_FOUND');
    expect((await d.refAct('e1', 'select', 'unit 14')).success).toBe(true);
  });

  it('an element whose text the page rewrote since the snapshot is named by its text now', async () => {
    const { d, send } = setup();
    await d.snapshot();
    send.text = 'Delete';
    const r = await d.refAct('e2', 'click');
    expect(r.target).toEqual({ ref: 'e2', role: 'button', name: 'Delete', was: 'Send' });
    send.text = 'Send';
    expect((await d.refAct('e2', 'click')).target).toEqual({ ref: 'e2', role: 'button', name: 'Send' });
  });

  it('press takes the spellings agents are taught (ctrl+a, enter, mod+s, down) and refuses an unknown key as invalid arguments', async () => {
    const { d, field } = setup();
    await d.snapshot();
    for (const k of ['ctrl+a', 'enter', 'mod+s', 'down', 'Tab Tab']) expect((await d.refAct('e1', 'press', k)).success, k).toBe(true);
    expect(field.calls).toEqual(['press Control+a', 'press Enter', 'press ControlOrMeta+s', 'press ArrowDown', 'press Tab', 'press Tab']);
    field.press = async (k: string) => { throw new Error(`elementHandle.press: Unknown key: "${k}"`); };
    const bad = await d.refAct('e1', 'press', 'hyper');
    expect(bad.error).toMatch(/^invalid arguments: unknown key "hyper"; nothing was pressed/);
    expect(classifyResult(bad.error!, true, true)?.code).toBe('INVALID_ARGS');
  });

  it('confirm mode reads the question before an element as its name only for a button or a link', async () => {
    const opt = fakeEl('DIV', { text: '3x + 6' });
    const icon = fakeEl('DIV', { text: '' });
    const main = fakeFrame('https://app.example/', [
      { row: { role: 'clickable', ctx: 'Remove the brackets and simplify 3(x+2):' }, el: opt },
      { row: { role: 'button', ctx: 'Delete my account' }, el: icon },
    ]);
    const page = { mainFrame: () => main, frames: () => [main], url: () => 'https://app.example/', title: async () => 'T', isClosed: () => false };
    const d = new CDPDriver();
    d.attachToPage(page as never);
    await d.snapshot();
    expect((await d.refName('e1')).join(' ')).not.toMatch(/Remove/);
    expect(await d.refName('e2')).toEqual(['Delete my account']);
  });
});

describe('tools: refs', () => {
  const agent = (name: string) => buildUnifiedTools().find(t => t.name === name)!;
  const cdp = (name: string) => getCdpTools().find(t => t.name === name)!;
  const connected = (d: CDPDriver) => ({ cdp: Object.assign(d, { isConnected: async () => true }) }) as never;

  it('a stale ref is STALE_REF with a new browser snapshot next; click and type by ref name the element', async () => {
    const { d, send } = setup();
    const ctx = connected(d);
    const text = (await cdp('cdp_snapshot').handler({}, ctx)).text;
    const clicked = await agent('browser_click').execute({ ref: refOn(text, '"Send"') }, ctx);
    expect(clicked).toMatchObject({ success: true, text: 'Clicked e2 button "Send" (browser)' });
    const typed = await agent('browser_type').execute({ ref: 'e1', text: '42' }, ctx);
    expect(typed.text).toBe('Set (read back ✓) "e1" = 2 chars (browser e1)');
    send.connected = false;
    const stale = await agent('browser_click').execute({ ref: 'e2' }, ctx);
    expect(stale.success).toBe(false);
    expect(classifyResult(stale.text, true, true)).toMatchObject({ code: 'STALE_REF', next: 'browser {"action":"snapshot"}' });
  });

  it('a ref with a selector, text, label or frame is refused, nothing done', async () => {
    const { d, field } = setup();
    const ctx = connected(d);
    await d.snapshot();
    for (const [tool, args] of [
      [agent('browser_click'), { ref: 'e2', text: 'Send' }],
      [agent('browser_type'), { ref: 'e1', text: '1', label: 'Age' }],
    ] as const) {
      const r = await tool.execute(args, ctx);
      expect(r.text).toMatch(/^invalid arguments: give ref, or /);
    }
    const sel = await cdp('cdp_select_option').handler({ ref: 'e1', selector: '#u', value: 'cm' }, ctx);
    expect(classifyResult(sel.text, true, true)?.code).toBe('INVALID_ARGS');
    expect(field.calls).toEqual([]);
  });

  it('select_option and scroll by ref alone pass the compact required check; without either target they ask for one', async () => {
    const { d } = setup();
    const ctx = connected(d);
    await d.snapshot();
    const browser = getCompactTools().find(t => t.name === 'browser')!;
    const r = await browser.handler({ action: 'select_option', ref: 'e2', value: 'cm' }, ctx);
    expect(r.text).toMatch(/^e2 is a button, not a <select>/);   // reached the driver: not "missing required field"
    const s = await browser.handler({ action: 'scroll', ref: 'e1' }, ctx);
    expect(s.text).toBe('Scrolled e1 textbox into view (browser)');
    expect((await browser.handler({ action: 'select_option', value: 'cm' }, ctx)).text).toMatch(/missing required field\(s\): selector \(or ref/);
    expect((await browser.handler({ action: 'scroll' }, ctx)).text).toMatch(/missing required field\(s\): direction/);
  });

  it('check reads the state back; already in that state clicks nothing', async () => {
    const box = fakeEl('INPUT', { type: 'checkbox', checked: false, label: 'Agree' });
    box.setChecked = async (on: boolean) => { box.calls.push(`check ${on}`); (box as unknown as { node: () => unknown }).node = (() => { const n = { isConnected: true, tagName: 'INPUT', type: 'checkbox', checked: on, getAttribute: () => null }; return () => n; })(); };
    const main = fakeFrame('https://app.example/', [{ row: { role: 'checkbox', name: 'Agree' }, el: box }]);
    const page = { mainFrame: () => main, frames: () => [main], url: () => 'https://app.example/', title: async () => 'T', isClosed: () => false };
    const d = new CDPDriver();
    d.attachToPage(page as never);
    const ctx = connected(d);
    await d.snapshot();
    const on = await cdp('cdp_check').handler({ ref: 'e1' }, ctx);
    expect(on.text).toBe('Toggled (read back ✓) "Agree": now checked (browser e1 checkbox)');
    expect(classifyResult(on.text, false, true)?.outcome).toBe('confirmed');
    const again = await cdp('cdp_check').handler({ ref: 'e1', checked: true }, ctx);
    expect(again.text).toBe('Set (read back ✓) "Agree": already checked, nothing clicked (browser e1 checkbox)');
    expect(box.calls).toEqual(['check true']);
  });
});
