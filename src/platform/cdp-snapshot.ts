/**
 * Browser snapshot with element refs: every control and heading of the page and of all its iframes (cross-origin ones
 * too), each with a short ref (e12) the browser actions take instead of text, a label or a CSS selector. For the pages
 * where nothing has a name: an answer box after "What is 7 × 6?", a cell of a table, a div that is an answer option.
 *
 * - `snapshotWalker` runs in each frame (Playwright evaluates it there; an out-of-process iframe is a frame like any other)
 *   and returns the rows and the live elements. Names, context and redaction are decided in the page: a password or card
 *   value never crosses CDP. The DOM is never written to.
 * - `RefHolder` keeps the current snapshot's refs and tells why an old one no longer resolves. Refs are numbered across
 *   snapshots (snapshot #1 issues e1…e57, #2 e58…), so an old ref can never land on another element.
 * - `renderSnapshot` is the text an agent reads: pure, so paging and scope slice one snapshot and never walk the page again.
 */

import { quoteScreenText, wrapUntrustedScreenContent } from '../core/untrusted-screen-content';

/** One listed element, as the walker reports it. Text fields are the page's, already cut. */
export interface SnapRow {
  role: string;
  name: string;
  /** A heading's level. */
  level?: number;
  value?: string;
  /** A native <select>'s options, "a|b|c" (at most 8, then |+N). */
  options?: string;
  flags: string[];
  /** Nearby text, for an element with no name (or a name another element shares): what comes before it (the question), and a short unit after it. */
  ctx?: string;
  after?: string;
  desc?: string;
  group?: string;
  row?: string;
  col?: string;
  placeholder?: string;
  title?: string;
  /** Index of the structural row it sits in, or -1. */
  parent: number;
  /** A password, card or one-time-code field: only whether it is filled. */
  secret?: boolean;
  filled?: boolean;
  /** A container (heading, group, table, dialog…): an indent parent, and a scope or scroll target. */
  structural?: boolean;
}

export interface WalkResult { rows: SnapRow[]; truncated: boolean }

/** At most this many rows from one frame, and from one snapshot in all. */
export const FRAME_ROWS = 400;
export const SNAPSHOT_ROWS = 800;

/* global document, window, getComputedStyle -- snapshotWalker runs in the page */
/**
 * Runs in the page (serialized by Playwright): nothing outside this function is reachable from it. `any` is used for DOM
 * shapes the lib types do not reach (labels, selectedOptions, assignedElements) without a cast at every line.
 * Returns `{ rows, els, truncated }`: `els[i]` is the element of `rows[i]`.
 */
export function snapshotWalker(arg: { max: number }): { rows: SnapRow[]; els: Element[]; truncated: boolean } {
  const max = arg.max;
  const doc: any = document;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const flat = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const cut = (s: unknown, n = 80) => { const t = flat(s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
  const tail = (s: string, n = 80) => (s.length > n ? `…${s.slice(s.length - n + 1)}` : s);
  const attr = (el: any, a: string): string => el.getAttribute(a) ?? '';
  // The same rule as getInteractiveElements in cdp-driver.ts: a password, card, one-time-code or password-manager field.
  const isSecret = (el: any) => el.type === 'password'
    || (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).some((t: string) => /^(cc-|one-time-code$|current-password$|new-password$)/.test(t));

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED']);
  const ARIA_ROLES: Record<string, string> = {
    link: 'link', button: 'button', textbox: 'textbox', searchbox: 'textbox', spinbutton: 'spinbutton', slider: 'slider',
    checkbox: 'checkbox', radio: 'radio', switch: 'switch', combobox: 'combobox', listbox: 'listbox', option: 'option',
    tab: 'tab', menuitem: 'menuitem', menuitemcheckbox: 'menuitemcheckbox', menuitemradio: 'menuitemradio', treeitem: 'treeitem',
    heading: 'heading', dialog: 'dialog', alertdialog: 'dialog', group: 'group', radiogroup: 'group', table: 'table',
    grid: 'grid', treegrid: 'grid', menu: 'menu', menubar: 'menu', tablist: 'tablist',
  };
  const STRUCTURAL = new Set(['heading', 'dialog', 'group', 'table', 'grid', 'menu', 'tablist', 'listbox']);
  /** Their text is their name: nothing inside them is listed. */
  const LEAF = new Set(['button', 'link', 'option']);
  const FROM_CONTENT = new Set(['button', 'link', 'option', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem',
    'clickable', 'heading', 'checkbox', 'radio', 'switch']);
  const GROUPABLE = new Set(['radio', 'option', 'checkbox', 'clickable']);

  const cursorOf = new Map<Element, string>();
  const cursor = (el: Element | null): string => {
    if (!el) return '';
    let c = cursorOf.get(el);
    if (c === undefined) { c = getComputedStyle(el).cursor; cursorOf.set(el, c); }
    return c;
  };
  const up = (el: any): any => el.parentElement ?? (el.getRootNode?.() as any)?.host ?? null;

  /** The role it is listed under, or '' when it is not listed. A native <select> is a combobox or a listbox with its options folded in. */
  const roleOf = (el: any): string => {
    const tag = el.tagName;
    const explicit = attr(el, 'role').trim().split(/\s+/)[0].toLowerCase();
    if (explicit && ARIA_ROLES[explicit]) return ARIA_ROLES[explicit];
    if (explicit === 'presentation' || explicit === 'none') return '';
    if (tag === 'A' && el.hasAttribute('href')) return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'INPUT') {
      const t = String(el.type || 'text').toLowerCase();
      if (t === 'hidden') return '';
      if (['button', 'submit', 'reset', 'image', 'file', 'color'].includes(t)) return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'number') return 'spinbutton';
      if (t === 'range') return 'slider';
      return 'textbox';
    }
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'SELECT') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (el.isContentEditable && !(el.parentElement?.isContentEditable)) return 'textbox';
    if (/^H[1-6]$/.test(tag)) return 'heading';
    if (tag === 'DIALOG' && el.open) return 'dialog';
    if (tag === 'FIELDSET') return 'group';
    if (tag === 'FORM' && (attr(el, 'aria-label') || attr(el, 'aria-labelledby'))) return 'group';
    if (tag === 'TABLE') return 'table';
    return '';
  };

  /** An element with no role that the page makes clickable: onclick, tabindex >= 0, or the outermost cursor:pointer. */
  const clickable = (el: any): boolean => {
    if (el === doc.body || el === doc.documentElement || el.tagName === 'LABEL') return false;
    const own = el.hasAttribute('onclick') || typeof el.onclick === 'function'
      || (el.hasAttribute('tabindex') && Number(attr(el, 'tabindex')) >= 0)
      || (cursor(el) === 'pointer' && cursor(up(el)) !== 'pointer');
    if (!own) return false;
    // A wrapper round a real control lists the control, not itself.
    return !el.querySelector('input:not([type=hidden]), select, textarea, button, a[href]');
  };

  const visible = (el: any): boolean => {
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ visibilityProperty: true });
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  };

  // 1. Walk the flattened tree (open shadow roots, slots) in document order.
  type Hit = { el: any; role: string };
  const hits: Hit[] = [];
  let truncated = false;
  const children = (el: any): any[] => {
    if (el.tagName === 'SLOT') {
      const a = el.assignedElements?.({ flatten: true }) ?? [];
      return a.length ? a : [...el.children];
    }
    return el.shadowRoot ? [...el.shadowRoot.children] : [...el.children];
  };
  const visit = (el: any): void => {
    if (hits.length >= max) { truncated = true; return; }
    if (SKIP_TAGS.has(el.tagName) || el.inert) return;
    let role = roleOf(el);
    if (!role && clickable(el)) role = 'clickable';
    if (role && el.tagName !== 'SLOT' && visible(el)) hits.push({ el, role });
    if (role && (LEAF.has(role) || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) return;
    for (const k of children(el)) visit(k);
  };
  if (doc.body) visit(doc.body);

  // 2. Implicit groups: two or more consecutive options, radios, checkboxes or clickable divs share a parent that has no
  //    role of its own. It gets a line (and the question before it as ctx).
  const inside = (anc: any, el: any): boolean => { for (let x = el; x; x = up(x)) if (x === anc) return true; return false; };
  const isStructural = (h: Hit) => STRUCTURAL.has(h.role) && h.el.tagName !== 'SELECT';   // a native list box is a control
  const listed = new Set(hits.map(h => h.el));
  const groups = new Map<any, number>();   // container → index of the first hit inside it
  for (let i = 0; i < hits.length;) {
    let j = i + 1;
    while (j < hits.length && GROUPABLE.has(hits[i].role) && hits[j].role === hits[i].role) j++;
    if (j - i >= 2) {
      let anc = up(hits[i].el);
      for (let k = i + 1; anc && k < j; k++) while (anc && !inside(anc, hits[k].el)) anc = up(anc);
      const usable = anc && !listed.has(anc) && anc !== doc.body && anc !== doc.documentElement && !attr(anc, 'role');
      // An explicit group (fieldset, radiogroup, listbox, menu, tab list) already holds them.
      const held = hits.some(h => isStructural(h) && h.role !== 'heading' && h.role !== 'table' && h.role !== 'grid' && inside(h.el, hits[i].el));
      if (usable && !held && !groups.has(anc)) groups.set(anc, hits.findIndex(h => inside(anc, h.el)));
    }
    i = j;
  }
  const ordered: Hit[] = [];
  const firstOf = new Map<number, any[]>();
  for (const [anc, at] of groups) firstOf.set(at, [...(firstOf.get(at) ?? []), anc]);
  hits.forEach((h, i) => {
    // Outer containers first: a container holding another comes before it.
    const ancs = (firstOf.get(i) ?? []).sort((a, b) => (inside(a, b) ? -1 : inside(b, a) ? 1 : 0));
    for (const anc of ancs) ordered.push({ el: anc, role: 'group' });
    ordered.push(h);
  });
  if (ordered.length > max) { ordered.length = max; truncated = true; }
  const controls = new Set(ordered.filter(h => !isStructural(h)).map(h => h.el));

  // 3. Names and context.
  const byIds = (el: any, ids: string) => ids.split(/\s+/).filter(Boolean)
    .map(id => (el.getRootNode?.() as any)?.getElementById?.(id) ?? doc.getElementById(id)).filter(Boolean)
    .map((e: any) => e.textContent).join(' ');
  const labelText = (label: any) => {
    const copy = label.cloneNode(true);
    for (const c of copy.querySelectorAll('input, select, textarea, button')) c.remove();
    return copy.textContent;
  };
  const nameOf = (el: any, role: string): string => {
    let n = cut(byIds(el, attr(el, 'aria-labelledby')));
    if (!n) n = cut(attr(el, 'aria-label'));
    if (!n && el.labels?.length) n = cut([...el.labels].map(labelText).join(' '));
    if (!n && el.tagName === 'FIELDSET') n = cut(el.querySelector(':scope > legend')?.textContent);
    if (!n && el.tagName === 'TABLE') n = cut(el.caption?.textContent);
    if (!n && el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type)) n = cut(el.value || (el.type === 'submit' ? 'Submit' : el.type === 'reset' ? 'Reset' : ''));
    if (!n && el.tagName !== 'INPUT' && FROM_CONTENT.has(role)) n = cut(el.innerText ?? el.textContent);
    if (!n) n = cut(attr(el, 'alt') || attr(el, 'title'));
    return n;
  };
  const textVisible = (p: any) => (typeof p.checkVisibility === 'function' ? p.checkVisibility({ visibilityProperty: true }) : p.getClientRects().length > 0);
  const inControl = (node: any, root: any): boolean => {
    for (let x = node.parentElement; x && x !== root; x = x.parentElement) if (controls.has(x)) return true;
    return false;
  };
  /** The text right before `el` (its question): backward in document order, stopping at another control or 80 characters. */
  const before = (el: any): string => {
    let root = el;
    for (let i = 0; i < 3 && root.parentElement && root !== doc.body; i++) root = root.parentElement;
    while (root.parentElement && root !== doc.body && getComputedStyle(root).display.startsWith('inline')) root = root.parentElement;
    const w = doc.createTreeWalker(root, 5 /* SHOW_ELEMENT | SHOW_TEXT */);
    w.currentNode = el;
    let out = '';
    for (let n = w.previousNode(); n && out.length < 80; n = w.previousNode()) {
      if (n.nodeType === 1) { if (controls.has(n)) break; continue; }
      const p = n.parentElement;
      if (!p || SKIP_TAGS.has(p.tagName) || p.closest('select, option')) continue;
      if (inControl(n, root)) break;
      // Another control's label is that control's name, not this element's question.
      const lab = p.closest('label');
      if (lab && lab.control && lab.control !== el && controls.has(lab.control)) break;
      const t = flat(n.nodeValue);
      if (!t || !textVisible(p)) continue;
      out = out ? `${t} ${out}` : t;
    }
    return tail(out, 80);
  };
  /** Short text right after `el` in its parent: the unit of `x = [__] cm`. */
  const after = (el: any): string => {
    for (let n = el.nextSibling; n; n = n.nextSibling) {
      if (n.nodeType === 1 && (controls.has(n) || [...controls].some(c => n.contains(c)))) return '';
      const t = flat(n.nodeType === 3 ? n.nodeValue : n.nodeType === 1 && textVisible(n) ? n.textContent : '');
      if (t) return t.length <= 20 ? t : '';
    }
    return '';
  };
  const cellsOf = (r: any): any[] => [...r.children].filter((c: any) => c.tagName === 'TD' || c.tagName === 'TH'
    || /^(cell|gridcell|columnheader|rowheader)$/.test(attr(c, 'role')));
  const tablePos = (el: any): { row?: string; col?: string } => {
    const cell = el.closest('td, th, [role=cell], [role=gridcell]');
    const row = cell?.closest('tr, [role=row]');
    const table = cell?.closest('table, [role=table], [role=grid], [role=treegrid]');
    if (!cell || !row || !table) return {};
    let idx = 0;
    for (const c of cellsOf(row)) { if (c === cell) break; idx += c.colSpan || 1; }
    const rows: any[] = table.tagName === 'TABLE' ? [...table.rows] : [...table.querySelectorAll('[role=row]')];
    let head = table.tHead?.rows?.[0];
    if (!head && rows[0] && rows[0] !== row && cellsOf(rows[0]).every((c: any) => c.tagName === 'TH' || attr(c, 'role') === 'columnheader')) head = rows[0];
    const out: { row?: string; col?: string } = {};
    if (head && head !== row) {
      let i = 0;
      for (const h of cellsOf(head)) {
        const span = h.colSpan || 1;
        if (idx >= i && idx < i + span) { out.col = cut(h.textContent, 40) || undefined; break; }
        i += span;
      }
    }
    const rh = cellsOf(row).find((c: any) => c !== cell && (attr(c, 'scope') === 'row' || attr(c, 'role') === 'rowheader' || c.tagName === 'TH'));
    const first = cellsOf(row)[0];
    const rowName = cut((rh ?? (first !== cell ? first : null))?.textContent, 40);
    if (rowName) out.row = rowName;
    return out;
  };

  // 4. Rows.
  const rows: SnapRow[] = [];
  const els: Element[] = [];
  const stack: Array<{ el: any; i: number }> = [];
  const groupNamed = new Set(ordered.filter(h => h.role === 'group').map(h => h.el));
  const nameAt = ordered.map(h => nameOf(h.el, h.role));
  // Controls that share a role and a name ("Answer", "Check" once per part) get their context too: the name alone cannot tell them apart.
  const seen = new Map<string, number>();
  const key = (role: string, name: string) => `${role}\n${name}`;
  ordered.forEach((h, i) => { if (nameAt[i]) seen.set(key(h.role, nameAt[i]), (seen.get(key(h.role, nameAt[i])) ?? 0) + 1); });
  ordered.forEach((h, i) => {
    const el = h.el;
    while (stack.length && !inside(stack[stack.length - 1].el, el)) stack.pop();
    const structural = isStructural(h);
    const row: SnapRow = { role: h.role, name: nameAt[i], flags: [], parent: stack.length ? stack[stack.length - 1].i : -1 };
    if (structural) row.structural = true;
    if (h.role === 'heading') row.level = Number(/^H([1-6])$/.exec(el.tagName)?.[1] ?? attr(el, 'aria-level')) || undefined;
    const tag = el.tagName;
    // The same scope as getInteractiveElements in cdp-driver.ts: a text field, a <select> or an editable element, not a toggle.
    const field = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && el.type !== 'checkbox' && el.type !== 'radio')
      || el.isContentEditable || attr(el, 'role') === 'textbox';
    const secret = field && isSecret(el);
    // Value and state. A secret field's value never leaves the page (nor a secret <select>'s options): only whether it is filled.
    if (secret) {
      row.secret = true;
      row.filled = !!flat(tag === 'SELECT' ? [...el.selectedOptions].map((o: any) => o.text).join('')
        : tag === 'INPUT' || tag === 'TEXTAREA' ? el.value : el.innerText);
    } else if (tag === 'SELECT') {
      const opts: any[] = [...el.options];
      row.value = cut([...el.selectedOptions].map((o: any) => o.label || o.text).join(', '), 60);
      const names = opts.slice(0, 8).map(o => cut(o.label || o.text, 30).replace(/\|/g, '/'));
      row.options = names.join('|') + (opts.length > 8 ? `|+${opts.length - 8}` : '');
    } else if ((tag === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'color'].includes(el.type)) || tag === 'TEXTAREA') {
      if (el.value) row.value = cut(el.value, 60);
    } else if (h.role === 'textbox' && el.isContentEditable) {
      const t = cut(el.innerText, 60);
      if (t) row.value = t;
    } else if ((h.role === 'slider' || h.role === 'spinbutton') && tag !== 'INPUT') {
      const v = attr(el, 'aria-valuetext') || attr(el, 'aria-valuenow');
      if (v) row.value = cut(v, 60);
    }
    const flag = (f: string) => row.flags.push(f);
    if (['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(h.role)) {
      const on = tag === 'INPUT' ? !!el.checked : attr(el, 'aria-checked') === 'true';
      flag(on ? 'checked' : 'unchecked');
    }
    if (attr(el, 'aria-selected') === 'true') flag('selected');
    if (attr(el, 'aria-expanded') === 'true') flag('expanded');
    else if (attr(el, 'aria-expanded') === 'false') flag('collapsed');
    if (el.disabled || attr(el, 'aria-disabled') === 'true') flag('disabled');
    if (el.readOnly || attr(el, 'aria-readonly') === 'true') flag('readonly');
    if (el.required || attr(el, 'aria-required') === 'true') flag('required');
    if (attr(el, 'aria-invalid') === 'true' || (typeof el.checkValidity === 'function' && el.value && !el.checkValidity())) flag('invalid');
    if (el === (el.getRootNode?.() as any)?.activeElement) flag('focused');
    const r = el.getBoundingClientRect();
    if (vw > 0 && vh > 0 && (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw)) flag('offscreen');
    // Context, for an element with no name, or one whose role and name another element of this frame shares.
    const dup = !!row.name && !structural && (seen.get(key(h.role, row.name)) ?? 0) > 1;
    if ((!row.name || dup) && h.role !== 'heading') {
      const desc = cut(byIds(el, attr(el, 'aria-describedby')));
      if (desc) row.desc = desc;
      const g = el.parentElement?.closest('fieldset, [role=group], [role=radiogroup]');
      if (g && !groupNamed.has(g) && !listed.has(g)) {
        const gn = g.tagName === 'FIELDSET' ? cut(g.querySelector(':scope > legend')?.textContent) : nameOf(g, 'group');
        if (gn) row.group = gn;
      }
      const pos = structural ? {} : tablePos(el);
      if (pos.row) row.row = pos.row;
      if (pos.col) row.col = pos.col;
      if (!pos.row && !pos.col) {
        const c = before(el);
        if (c) row.ctx = c;
        if (!structural) {
          const a = after(el);
          if (a) row.after = a;
        }
      }
    }
    const ph = cut(attr(el, 'placeholder') || attr(el, 'aria-placeholder'), 40);
    if (ph) row.placeholder = ph;
    const title = cut(attr(el, 'title'), 40);
    if (title && title !== row.name) row.title = title;
    if (structural) stack.push({ el, i: rows.length });
    rows.push(row);
    els.push(el);
  });
  return { rows, els, truncated };
}

// ─── Refs ────────────────────────────────────────────────────────────

/** One frame of a snapshot, as the output names it. */
export interface SnapFrame {
  /** The page itself: no header line. */
  main: boolean;
  /** The iframe's origin (never its full URL). */
  label: string;
  crossOrigin: boolean;
  title?: string;
  count: number;
  truncated: boolean;
  /** It did not answer in time, or was left out by the snapshot cap. */
  skipped?: 'timeout' | 'cap';
}

export interface SnapEntry<H = unknown, F = unknown> {
  n: number;
  row: SnapRow;
  frameIdx: number;
  depth: number;
  parentN?: number;
  handle: H;
  frame: F;
  /** The frame's URL when the snapshot was taken: an iframe that moved on (a hash, a pushState) makes the ref stale. */
  frameUrl: string;
}

export interface Snapshot<H = unknown, F = unknown> {
  id: number;
  page: object;
  url: string;
  title: string;
  frameFilter?: string;
  frames: SnapFrame[];
  entries: SnapEntry<H, F>[];
  first: number;
  last: number;
}

/** What one frame's walk gave, for `RefHolder.issue`. */
export interface FrameWalk<H, F> { info: SnapFrame; frame: F; rows: SnapRow[]; handles: Array<H | null> }

/** `e12`, `[e12]`, `ref=e12` → 12; anything else → null. */
export function parseRef(raw: unknown): number | null {
  const m = /^\s*\[?\s*(?:ref\s*=\s*)?e(\d{1,9})\s*\]?\s*$/i.exec(String(raw ?? ''));
  const n = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const DEPTH_CAP = 6;

/** The words every stale-ref refusal starts with: result-codes.ts reads them as STALE_REF. The next step: `instead`, else a new snapshot. */
export function refRejected(ref: string, reason: string, instead?: string): string {
  const shown = parseRef(ref) !== null ? `e${parseRef(ref)}` : quoteScreenText(String(ref).slice(0, 20));
  return `browser ref ${shown} rejected: ${reason}. Nothing was done. ${instead ?? 'Take a new snapshot: browser {"action":"snapshot"}'}`;
}

/**
 * The refs of the current snapshot. Only the current snapshot resolves; for an older ref the holder still knows which
 * snapshot issued it, to say why it no longer works. `alive` tells whether a handle's element is still in the page;
 * `dispose` lets go of one.
 */
export class RefHolder<H, F extends { isDetached(): boolean; url(): string }> {
  private nextRef = 1;
  private nextId = 1;
  private history: Array<{ id: number; first: number; last: number }> = [];
  private cleared: string | null = null;
  current: Snapshot<H, F> | null = null;

  constructor(
    private readonly alive: (h: H) => Promise<boolean>,
    private readonly dispose: (h: H) => void,
  ) {}

  /** The last ref any snapshot issued (0 before the first). */
  get lastIssued(): number { return this.nextRef - 1; }

  /** A new snapshot: the earlier one's refs stop resolving, and its handles are let go. */
  issue(page: object, url: string, title: string, walks: Array<FrameWalk<H, F>>, frameFilter?: string): Snapshot<H, F> {
    this.drop();
    const entries: SnapEntry<H, F>[] = [];
    const first = this.nextRef;
    walks.forEach((w, frameIdx) => {
      const local: Array<SnapEntry<H, F> | undefined> = [];
      const frameUrl = w.frame.url();
      w.rows.forEach((row, i) => {
        const handle = w.handles[i];
        if (handle === null || handle === undefined) return;
        const parent = row.parent >= 0 ? local[row.parent] : undefined;
        const e: SnapEntry<H, F> = { n: this.nextRef++, row, frameIdx, depth: parent ? Math.min(parent.depth + 1, DEPTH_CAP) : 0, parentN: parent?.n, handle, frame: w.frame, frameUrl };
        local[i] = e;
        entries.push(e);
      });
      w.info.count = local.filter(Boolean).length;
    });
    const snap: Snapshot<H, F> = { id: this.nextId++, page, url, title, frameFilter, frames: walks.map(w => w.info), entries, first, last: this.nextRef - 1 };
    this.history.push({ id: snap.id, first, last: snap.last });
    if (this.history.length > 50) this.history.shift();
    this.current = snap;
    this.cleared = null;
    return snap;
  }

  /** Forget the current snapshot (a navigation, another tab, a new connection): its refs stop resolving. */
  clear(why: string): void {
    if (this.current) this.cleared = why;
    this.drop();
  }

  private drop(): void {
    const old = this.current;
    this.current = null;
    if (old) for (const e of old.entries) { try { this.dispose(e.handle); } catch { /* already gone */ } }
  }

  /** The current snapshot's entry for `ref`, without checking the page (confirm mode's name lookup). */
  peek(ref: unknown): SnapEntry<H, F> | null {
    const n = parseRef(ref);
    const s = this.current;
    if (n === null || !s || n < s.first || n > s.last) return null;
    return s.entries.find(e => e.n === n) ?? null;
  }

  /** Why `ref` cannot be used without looking at the page, or null when the current snapshot issued it. */
  private refusal(ref: unknown): string | null {
    const n = parseRef(ref);
    if (n === null || n > this.lastIssued) return 'no snapshot issued it';
    const s = this.current;
    if (s && n >= s.first && n <= s.last) return s.entries.some(e => e.n === n) ? null : 'no snapshot issued it';
    const from = this.history.find(h => n >= h.first && n <= h.last);
    if (!from) return 'it is from a snapshot too old to resolve';
    if (s) return `snapshot #${from.id} was replaced by #${s.id}`;
    return `${this.cleared ?? 'its snapshot is gone'} after snapshot #${from.id}`;
  }

  /**
   * Resolve `ref` for an act or a read, checking in order: it is a ref the current snapshot issued; that snapshot's page
   * is the active page; the page did not navigate (the hash counts: a quiz player that reuses its input for the next
   * question changes it); the element's iframe is still there and did not navigate either; the element is still in the page.
   */
  async resolve(ref: unknown, live: { page: object | null; url: string | null; closed?: boolean }): Promise<{ entry: SnapEntry<H, F> } | { error: string }> {
    const why = this.refusal(ref);
    const shown = String(ref);
    if (why) {
      // A ref of a replaced snapshot: the latest one is already in hand, and a new snapshot would replace its refs too.
      const s = this.current;
      const latest = s && why.startsWith('snapshot #') && s.last >= s.first
        ? `Use the refs of snapshot #${s.id} (e${s.first}-e${s.last}), the latest` : undefined;
      return { error: refRejected(shown, why, latest) };
    }
    const s = this.current!;
    const entry = this.peek(ref)!;
    if (live.page !== s.page || live.closed) return { error: refRejected(shown, 'another tab is active now, not the one the snapshot read') };
    if (live.url !== s.url) return { error: refRejected(shown, 'the page navigated since the snapshot') };
    if (entry.frame.isDetached()) return { error: refRejected(shown, 'its iframe is gone') };
    let frameUrl: string | null = null;
    try { frameUrl = entry.frame.url(); } catch { /* gone: refused below */ }
    if (frameUrl !== entry.frameUrl) return { error: refRejected(shown, 'its iframe navigated since the snapshot') };
    let ok: boolean;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      ok = await Promise.race([
        this.alive(entry.handle).catch(() => false),
        new Promise<boolean>(r => { timer = setTimeout(() => r(false), 1000); }),
      ]);
    } finally { clearTimeout(timer); }
    if (!ok) return { error: refRejected(shown, 'the element is gone (the page re-rendered it)') };
    return { entry };
  }
}

// ─── Rendering ───────────────────────────────────────────────────────

const q = (s: string) => quoteScreenText(s);

/** One element's line, without indentation. Every page text is quoted, so a value cannot pose as a ref or end the block. */
export function elementLine(e: { n: number; row: SnapRow }): string {
  const r = e.row;
  const parts = [r.name ? `${r.role} ${q(r.name)}` : r.role, `[e${e.n}]`];
  if (r.level) parts.push(`h${r.level}`);
  for (const k of ['desc', 'group', 'row', 'col', 'ctx', 'after', 'placeholder', 'title'] as const) {
    const v = r[k];
    if (v) parts.push(`${k}:${q(v)}`);
  }
  if (r.secret) parts.push(r.filled ? '(filled)' : '(empty)');
  else if (r.value !== undefined) parts.push(`value:${q(r.value)}`);
  if (r.options !== undefined) parts.push(`options:${q(r.options)}`);
  parts.push(...r.flags);
  return parts.join(' ');
}

function frameHeader(f: SnapFrame): string {
  return `frame ${q(f.label)}${f.title ? ` title:${q(f.title)}` : ''}${f.crossOrigin ? ' (cross-origin)' : ''}`;
}

export interface RenderOpts {
  /** Only this element and what is inside it. */
  scope?: number;
  offset?: number;
  limit?: number;
  /** Said before the block, in clawdcursor's own words. */
  note?: string;
}

/** The snapshot as an agent reads it: header and footer in clawdcursor's words, the elements in one untrusted block. */
export function renderSnapshot(s: Snapshot, opts: RenderOpts = {}): string {
  const limit = Math.max(1, Math.min(300, Math.floor(opts.limit ?? 100)));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  let list = s.entries;
  let base = 0;
  let under = '';
  if (opts.scope !== undefined) {
    const root = s.entries.find(e => e.n === opts.scope);
    if (!root) return refRejected(`e${opts.scope}`, 'no snapshot issued it');
    const inScope = new Set([root.n]);
    list = [root];
    for (const e of s.entries) if (e.parentN !== undefined && inScope.has(e.parentN)) { inScope.add(e.n); list.push(e); }
    base = root.depth;
    under = ` under e${root.n}`;
  }
  const page = list.slice(offset, offset + limit);
  const frameCount = s.frames.filter(f => !f.skipped && (f.main || f.count > 0)).length;
  const lines: string[] = [];
  let lastFrame = -1;
  for (const e of page) {
    const f = s.frames[e.frameIdx];
    if (e.frameIdx !== lastFrame && !f.main) lines.push(frameHeader(f));
    lastFrame = e.frameIdx;
    const depth = Math.max(0, e.depth - base) + (f.main ? 0 : 1);
    lines.push(`${'  '.repeat(Math.min(depth, DEPTH_CAP + 1))}${elementLine(e)}`);
  }
  const range = page.length ? `Lines ${offset + 1}-${offset + page.length} of ${list.length}${under}.` : `No lines from ${offset + 1}: there are ${list.length}${under}.`;
  const head = `Browser snapshot #${s.id} of ${q(s.title || '(untitled)')}: ${s.entries.length} element${s.entries.length === 1 ? '' : 's'} in ${frameCount} frame${frameCount === 1 ? '' : 's'}${s.frameFilter ? ` whose URL holds ${q(s.frameFilter)}` : ''}. ${range}`;
  const foot: string[] = [];
  if (offset + page.length < list.length) {
    const more: Record<string, unknown> = { action: 'snapshot', ...(opts.scope !== undefined ? { ref: `e${opts.scope}` } : {}), offset: offset + page.length };
    if (s.frameFilter) more.frame = s.frameFilter;
    foot.push(`More: browser ${JSON.stringify(more)}`);
  }
  const capped = s.frames.filter(f => f.truncated && !f.skipped);
  for (const f of capped) foot.push(`${f.main ? 'The page' : `Frame ${q(f.label)}`} was capped at ${FRAME_ROWS} elements: scope with frame or ref.`);
  const cap = s.frames.filter(f => f.skipped === 'cap');
  if (cap.length) foot.push(`${cap.length} iframe${cap.length === 1 ? '' : 's'} not listed: the snapshot holds at most ${SNAPSHOT_ROWS} elements. Scope with frame: ${cap.map(f => q(f.label)).join(', ')}.`);
  const slow = s.frames.filter(f => f.skipped === 'timeout');
  if (slow.length) foot.push(`${slow.length} iframe${slow.length === 1 ? '' : 's'} did not answer in time and ${slow.length === 1 ? 'is' : 'are'} not listed: ${slow.map(f => q(f.label)).join(', ')}.`);
  if ((foot.length || offset > 0) && s.frames.length > 1) {
    foot.push(`Per frame: ${s.frames.filter(f => !f.skipped && (f.main || f.count > 0)).map(f => `${f.main ? 'the page' : q(f.label)} ${f.count}`).join(', ')}.`);
  }
  if (!s.entries.length) foot.push('Nothing to list: the page shows no controls or headings yet. Wait for it to load, then take a new snapshot.');
  const body = lines.length ? `\n${wrapUntrustedScreenContent(lines.join('\n'))}` : '';
  return `${opts.note ? `${opts.note} ` : ''}${head}${body}${foot.length ? `\n${foot.join('\n')}` : ''}`;
}

// ─── For the tools ───────────────────────────────────────────────────

/**
 * A ref's element as a result names it: `e12 button "Send"` (the name is the page's text, quoted). Named by its text now
 * when the page rewrote it since the snapshot: `e5 clickable "9" (the snapshot said "4")`.
 */
export function refWho(t: { ref: string; role: string; name: string; was?: string } | undefined, ref: string): string {
  if (!t) return ref;
  return `${t.ref} ${t.role}${t.name ? ` ${quoteScreenText(t.name)}` : ''}${t.was ? ` (the snapshot said ${quoteScreenText(t.was)})` : ''}`;
}

/** A ref with text, a selector, a label or a frame is two targets: refused, so the act is never a guess between them. */
export function refConflict(args: Record<string, unknown>, others: string[]): string | null {
  const given = others.filter(k => typeof args[k] === 'string' ? (args[k] as string).trim() !== '' : args[k] !== undefined && args[k] !== null);
  return given.length
    ? `invalid arguments: give ref, or ${others.join('/')}, not both (got ref and ${given.join(', ')}). Nothing was done.`
    : null;
}

/** The ref argument, trimmed; undefined when absent or empty. */
export const refArg = (args: Record<string, unknown>): string | undefined =>
  (typeof args.ref === 'string' && args.ref.trim()) || undefined;
