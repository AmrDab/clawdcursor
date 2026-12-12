/**
 * browser read_text, page side (#512, #513). A selector read took the first match in document order, even a closed modal the
 * app keeps in the DOM; a read with no selector fell back to textContent, which holds <script> text (a Next.js page returns
 * `self.__next_f.push(...)`). The page function runs here against a tiny fake DOM: no browser.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { CDPDriver } from '../platform/cdp-driver';

type FakeEl = {
  tag: string; innerText: string; textContent: string; shown: boolean; visibility: string; kids: FakeEl[];
  getClientRects(): unknown[]; querySelectorAll(sel: string): FakeEl[]; matches(sel: string): boolean; cloneNode(): FakeEl; remove(): void;
};
/** `inner` is what a rendered element's innerText gives ('' while the page is not rendered); `kids` are children, `text` their own text. */
function el(tag: string, o: { inner?: string; text?: string; shown?: boolean; visibility?: string; kids?: FakeEl[] } = {}): FakeEl {
  const kids = o.kids ?? [];
  const e: FakeEl = {
    tag, innerText: o.inner ?? '', shown: o.shown ?? true, visibility: o.visibility ?? 'visible', kids,
    get textContent() { return (o.text ?? '') + kids.map(k => k.textContent).join(''); },
    getClientRects() { return e.shown ? [{}] : []; },
    querySelectorAll(sel: string) { const tags = sel.split(',').map(s => s.trim()); return kids.filter(k => tags.includes(k.tag)); },
    matches(sel: string) { return sel.split(',').map(s => s.trim()).includes(tag); },
    cloneNode() { return el(tag, { ...o, kids: kids.map(k => k.cloneNode()) }); },
    remove() { /* set by the parent below */ },
  } as FakeEl;
  for (const k of kids) k.remove = () => { kids.splice(kids.indexOf(k), 1); };
  return e;
}

const g = globalThis as Record<string, unknown>;
function pageWith(matches: Record<string, FakeEl[]>) {
  g.document = { querySelectorAll: (sel: string) => matches[sel] ?? [], querySelector: (sel: string) => matches[sel]?.[0] ?? null };
  g.getComputedStyle = (e: FakeEl) => ({ visibility: e.visibility });
  const frame = {
    url: () => 'https://app.example/', name: () => '', parent: null, parentFrame: () => null,
    evaluate: async (fn: (a: unknown) => unknown, arg: unknown) => fn(arg),
  };
  const d = new CDPDriver();
  d.attachToPage({ mainFrame: () => frame, frames: () => [frame], url: () => frame.url(), title: async () => 'App' } as never);
  return d;
}
afterEach(() => { delete g.document; delete g.getComputedStyle; });

describe('read_text with a selector picks the visible match (#512)', () => {
  it('skips a hidden first dialog and reads the one on screen', async () => {
    const closed = el('div', { inner: 'First dialog', shown: false });
    const open = el('div', { inner: 'Second dialog' });
    expect(await pageWith({ '[role="dialog"]': [closed, open] }).readText('[role="dialog"]')).toBe('Second dialog');
  });

  it('skips a match whose computed visibility is hidden', async () => {
    const ghost = el('div', { inner: 'Ghost', visibility: 'hidden' });
    const real = el('div', { inner: 'Real' });
    expect(await pageWith({ '.x': [ghost, real] }).readText('.x')).toBe('Real');
  });

  it('with no visible match reads the first and says it is hidden', async () => {
    const a = el('div', { inner: 'Old modal', shown: false });
    const b = el('div', { inner: 'Older modal', shown: false });
    const out = await pageWith({ '.m': [a, b] }).readText('.m');
    expect(out).toContain('Old modal');
    expect(out).not.toContain('Older modal');
    expect(out).toMatch(/2 matches, none visible/);
  });

  it('a single visible match keeps the plain reply', async () => {
    expect(await pageWith({ main: [el('main', { inner: 'Hello' })] }).readText('main')).toBe('Hello');
  });
});

describe('read_text never returns script, style, noscript or template text (#513)', () => {
  const body = (inner: string) => el('body', {
    inner,
    kids: [
      el('script', { text: 'self.__next_f.push([1,"chunk"])' }),
      el('style', { text: '.a{color:red}' }),
      el('noscript', { text: 'enable javascript' }),
      el('template', { text: 'row template' }),
      el('p', { text: 'Visible words' }),
    ],
  });

  it('an empty innerText reads a clone without them', async () => {
    const out = await pageWith({ body: [body('')] }).readText();
    expect(out).toBe('Visible words');
  });

  it('a page whose only text is script text says it has no visible text yet', async () => {
    const only = el('body', { kids: [el('script', { text: 'self.__next_f.push([1,"x"])' })] });
    expect(await pageWith({ body: [only] }).readText()).toBe('[page has no visible text yet]');
  });

  it('a selector that is itself a script gives no script text', async () => {
    const out = await pageWith({ script: [el('script', { text: 'self.__next_f.push(1)' })] }).readText('script');
    expect(out).toBe('[page has no visible text yet]');
  });

  it('a rendered page still reads its innerText', async () => {
    expect(await pageWith({ body: [body('Rendered text')] }).readText()).toBe('Rendered text');
  });
});
