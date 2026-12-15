/**
 * Paste-as-type is only safe when the clipboard really holds what we meant to type.
 *
 * A clipboard write can fail silently — on Windows it is `Set-Clipboard` in a fresh PowerShell with a 2 s budget, and a
 * timeout or error was swallowed — and the Ctrl+V that followed then pasted the USER'S clipboard into the focused field.
 * Seen live (2026-10-19): typing a URL + Enter into Edge's address bar submitted the user's own clipboard contents as a
 * web search, twice. Every paste path checks the clipboard first and types the text instead when it does not hold it.
 *
 * What was typed or set is then read back from the field (readBackTyped, setResult).
 */
import type { PlatformAdapter, UiElement } from '../platform/types';
import { quoteScreenText } from '../core/untrusted-screen-content';
import { sleep } from '../sleep';

/**
 * What a select-all would select with `el` focused. Owner, 2026-11-15: a page turning blue under select-all looked broken,
 * and in TextEdit a replace by select-all wiped the user's document.
 * - 'field': a one-line field, so only its text.
 * - 'document': a document, a web page or a text area, so all of an editor's text or the whole page.
 * - 'other': a known role that is not text (a list, an item, a button), so every item or the whole page.
 * - 'unknown': nothing read, or a generic container (an app without accessibility reads as its pane), so no evidence.
 */
export function selectAllScope(el: Pick<UiElement, 'controlType' | 'multiline'> | null | undefined): 'field' | 'document' | 'other' | 'unknown' {
  const role = String(el?.controlType ?? '').replace(/^ControlType\./, '').toLowerCase();
  if (!role || /^(pane|window|custom|group|unknown)$/.test(role)) return 'unknown';
  if (/document|textarea|text area|webarea/.test(role)) return 'document';
  if (/^(edit|textfield|axtextfield|searchfield|axsearchfield|combobox|axcombobox|spinner)$/.test(role)) return el?.multiline ? 'document' : 'field';
  return 'other';
}

/** Clipboards differ in line endings and trailing whitespace (Windows reads come back trimmed). */
const same = (a: string, b: string): boolean => a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();

/**
 * Write `text` and confirm the clipboard holds it, trying twice. False: do NOT paste — type the text instead.
 * Never throws.
 */
export async function writeClipboardVerified(
  write: (text: string) => Promise<void>,
  read: () => Promise<string>,
  text: string,
  attempts = 2,
): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    try { await write(text); } catch { /* checked below */ }
    try { if (same(await read(), text)) return true; } catch { /* unreadable: not confirmed */ }
  }
  return false;
}

/**
 * After Ctrl/Cmd+V, wait until the paste has landed before the clipboard is put back. The keystroke is only posted: the
 * app reads the clipboard when it gets to it, and a busy one (an Electron app, a loaded browser tab, a remote session)
 * could otherwise read the RESTORED clipboard — typing the user's own clipboard where the text should go.
 *
 * Watches the focused field for the text, up to `maxMs`. A field that shows no value (a password box), or whose value
 * never changes (a canvas or code editor that does not report its text), gets the shorter `blindMs` instead. A slow
 * read (AT-SPI spawns a process per read) cannot push the wait past `maxMs`. Never throws.
 */
export async function waitForPaste(
  readFocusedValue: () => Promise<string | null | undefined>,
  text: string,
  opts: { minMs?: number; blindMs?: number; maxMs?: number; stepMs?: number } = {},
): Promise<void> {
  const { minMs = 100, blindMs = 400, maxMs = 1000, stepMs = 50 } = opts;
  const want = text.replace(/\r\n/g, '\n').trim();
  const t0 = Date.now();
  await sleep(minMs);
  let first: string | undefined;
  let changed = false;
  // Reads tried. "Nothing changed" needs two: on a loaded machine the first sleep can outlast the blind wait, and one
  // read alone cannot see a change (it gave up on a field that was still filling, after a single read).
  let reads = 0;
  for (;;) {
    const left = maxMs - (Date.now() - t0);
    if (left <= 0) return;
    reads++;
    let v: string | null | undefined = null;
    try { v = await Promise.race([readFocusedValue(), sleep(left).then(() => null)]); } catch { /* unreadable */ }
    if (typeof v === 'string') {
      const norm = v.replace(/\r\n/g, '\n');
      if (!want || norm.includes(want)) return;
      if (first === undefined) first = norm;
      else if (norm !== first) changed = true;
    }
    if (!changed && reads >= 2 && Date.now() - t0 >= blindMs) return;
    await sleep(stepMs);
  }
}

/**
 * Up to this many characters, typing is real keystrokes and the user's clipboard is never touched. Longer text is
 * pasted (verified, restored): keystrokes run ~20 ms a character, so 2,000 would take 40 s.
 */
export const TYPE_KEYS_MAX = 120;

/**
 * Whether `text` goes as keystrokes: short, and plain printable ASCII only. A newline or tab would be a KEY (Return sends
 * a chat message half-typed, Tab moves to the next field), and non-ASCII needs a helper that is not on every machine
 * (macOS without its accessibility helper refuses it) — those are pasted, as literal text, as before.
 */
export function typesAsKeys(text: string): boolean {
  return text.length <= TYPE_KEYS_MAX && /^[\x20-\x7e]*$/.test(text);
}

/** When the clipboard holds something other than text, text of at most this many characters (about 20 s) is typed as keys. */
export const NON_TEXT_KEYS_MAX = 1000;

/**
 * How text that is too long (or too unusual) to type as keys gets in: 'paste' (verified, then the old clipboard put back),
 * 'keys' or 'refuse'. A clipboard holding non-text data cannot be put back, so it is never pasted over: the text is typed
 * if that is safe (printable ASCII, no line break that would be a Return, short, and typing is private), else refused.
 */
export function pasteChoice(text: string, o: { nonTextClipboard: boolean; privateTyping: boolean }): 'paste' | 'keys' | 'refuse' {
  if (!o.nonTextClipboard) return 'paste';
  return o.privateTyping && text.length <= NON_TEXT_KEYS_MAX && /^[\x20-\x7e]*$/.test(text) ? 'keys' : 'refuse';
}

/** The refusal for a paste that would overwrite a clipboard of non-text data and cannot be typed instead. */
export const CLIPBOARD_HELD_REFUSAL =
  'refused: the clipboard holds an image, file or other non-text data that pasting would overwrite, and this text cannot be typed '
  + `as keys (it has line breaks or characters beyond printable ASCII, or is over ${NON_TEXT_KEYS_MAX} characters, or typing here is not private). `
  + 'Nothing was typed. Copy or clear the clipboard first, or ask the user to allow overwriting it.';

/**
 * 'match': the field shows the text. 'suffix': it shows the text with more after it — an inline autocomplete suggestion
 * (an address bar), the case where Return would go somewhere else — or, for a replaced field, in another format.
 * 'mismatch': it shows other text (the field rewrote it, or the keys went elsewhere). 'unknown': it cannot be told.
 */
export type ReadBack = 'match' | 'suffix' | 'mismatch' | 'unknown';

/** What a field's text looks like for comparison: line breaks and runs of spaces as one space. */
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Windows reads a field without a value pattern through TextPattern, capped at 1000 characters: past that, no verdict. */
const READ_CAP = 1000;

/** A plain number at the start of a text; a comma may be its decimal mark. */
const NUMBER = /^[-+]?\d+(?:[.,]\d+)?/;

/**
 * Does a field that was to hold `want`, and nothing else, hold it? The one rule behind every value-setting path (both
 * texts flattened; case is ignored, as the Windows bridge's own check does):
 *   - the same text is a 'match';
 *   - a NUMBER is compared as a number, against the number the field starts with (after a currency sign): "30.0",
 *     "30,00", "30 mm" and "$30.00" hold 30 (AT-SPI reads a value back as a float, a field adds decimals or a unit),
 *     "300" and "10030" do not — and for a number "starts with it" proves nothing;
 *   - a 'suffix' cannot be told from a success: other text with more AFTER it (an inline autocomplete suggestion), or
 *     the same letters and digits in another format ("1,000" for 1000, "(555) 123-4567", a card number in groups);
 *   - anything else is a 'mismatch' (old text that was not replaced, a rewrite).
 */
function holdsValue(shown: string, want: string): Exclude<ReadBack, 'unknown'> {
  const v = shown.toLowerCase(), w = want.toLowerCase();
  if (v === w) return 'match';
  const numeric = NUMBER.exec(w)?.[0] === w;
  if (numeric) {
    const amount = v.replace(/^\p{Sc}\s*/u, '');
    const n = NUMBER.exec(amount)?.[0];
    if (n !== undefined && !/\d/.test(amount.slice(n.length)) && Number(n.replace(',', '.')) === Number(w.replace(',', '.'))) return 'match';
  }
  const bare = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');
  return (!numeric && w && v.startsWith(w)) || (bare(w) && bare(v) === bare(w)) ? 'suffix' : 'mismatch';
}

/**
 * The warning when a field that can be read still reads empty after typing (#377). Not a failure, and no retype: an app
 * that takes keys through a hidden input it empties (an xterm.js terminal, Google Docs) reads the same way.
 */
export const EMPTY_AFTER_TYPING = 'read back: the focused field reads empty. The text may not have arrived (the keys went to another element, or a paste came too late), or the app takes keys through a hidden input it empties (a terminal, an online document editor). Read what the screen shows first (compile_ui or ocr); type again only if the text is not there.';

/** What a read of a field gave. `readable`: the read itself worked, so an empty `value` means the field IS empty. */
export type FieldRead = { value?: string; secure?: boolean; readable?: boolean; controlType?: string; name?: string };

/** Role words of a control that takes typed text, on any platform (Edit, Document, ComboBox, AXTextField, a search box…). */
const TEXT_ENTRY_ROLE = /edit|document|combo|text|entry|search|terminal|input|field|paragraph/i;

/**
 * Where the focus is when it is NOT a text field, as `Button 'Profile'`; undefined for a text field, or when the read gave no role
 * (then nothing is known, and nothing is claimed).
 */
export function notTextFieldFocus(el: Pick<FieldRead, 'controlType' | 'name'> | undefined): string | undefined {
  const type = el?.controlType?.trim();
  if (!type || TEXT_ENTRY_ROLE.test(type)) return undefined;
  return el?.name?.trim() ? `${type} '${truncateName(el.name.trim())}'` : type;
}
const truncateName = (n: string) => (n.length > 40 ? `${n.slice(0, 40)}…` : n);

/**
 * Read the focused field after typing. 'unknown' when it cannot be told — no focused element, a password field (its
 * value is withheld), a field that exposes no text (empty value: many custom controls), or a value at the read cap.
 * Polls briefly: a field can lag the keys. `value` is what the field showed (for the caller to report). Never throws.
 *
 * `whole`: the field was to be REPLACED, so it must hold the text and nothing else (holdsValue).
 *
 * `exact` (typing without a submit): ✓ only when the field's WHOLE value is the typed text (a trailing Tab or line break the
 * typing sent is ignored). Text that merely CONTAINS what was typed ("2680" after typing "80" onto a field that kept its
 * "26", live 2026-11-19) is 'suffix', never 'match': the reply then names the whole value, and the agent judges it.
 *
 * An empty read counts only when the reader says the field is `readable` (a by-name value read does, see fieldRead, and
 * so does the focused-element read): then a clear is confirmed, and a field that still shows nothing after typing or a
 * set is a 'mismatch' with value '' (#377: a paste that read the clipboard after it was restored); typing callers report
 * it as a warning only (EMPTY_AFTER_TYPING). Without `readable`, an empty read is also what an unreadable field gives,
 * and stays 'unknown'.
 */
export async function readBackTyped(
  focused: () => Promise<FieldRead | null | undefined>,
  text: string,
  opts: { maxMs?: number; stepMs?: number; submit?: boolean; whole?: boolean; exact?: boolean } = {},
): Promise<{ result: ReadBack; value?: string; secure?: boolean; elsewhere?: string }> {
  const { maxMs = 300, stepMs = 100, submit = false, whole = false, exact = false } = opts;
  const want = flat(text);
  if (!want && !whole) return { result: 'unknown' };
  const t0 = Date.now();
  let last: { result: ReadBack; value?: string; elsewhere?: string } = { result: 'unknown' };
  for (;;) {
    let el: FieldRead | null | undefined = null;
    try { el = await focused(); } catch { /* unreadable */ }
    if (el?.secure) return { result: 'unknown', secure: true };
    const raw = typeof el?.value === 'string' ? el.value : '';
    const v = raw.length >= READ_CAP ? '' : flat(raw);
    if (v || (el?.readable === true && raw.length < READ_CAP)) {
      // Before a submit the field must END with the text (Return goes to whatever follows it); otherwise anywhere will
      // do — typing into the middle of a document.
      const result = whole ? holdsValue(v, want)
        : exact && !submit ? (v === want ? 'match' : v.includes(want) ? 'suffix' : 'mismatch')
        : (submit ? v.endsWith(want) : v.includes(want)) ? 'match' : v.includes(want) ? 'suffix' : 'mismatch';
      if (result === 'match') return { result, value: v };
      last = { result, value: v, elsewhere: notTextFieldFocus(el ?? undefined) };
    }
    if (Date.now() - t0 >= maxMs) return last;
    await new Promise(r => setTimeout(r, stepMs));
  }
}

/**
 * What a by-name get-value says the field holds. Null: it could not be read — the read failed, or the element has no
 * value and the bridge answered with its NAME (`method` "name", `readable` false): that is not the field's text.
 * The bridges say `readable` themselves; a non-empty value was evidently read.
 */
export function fieldRead(res: { success: boolean; data?: Record<string, unknown> }): FieldRead | null {
  const d = res.data;
  if (!res.success || !d) return null;
  if (d.secure === true) return { secure: true };
  if (typeof d.value !== 'string' || /^name$/i.test(String(d.method))) return null;
  return (typeof d.readable === 'boolean' ? d.readable : d.value !== '') ? { value: d.value, readable: true } : null;
}

/** How the typing fallback went: 'typed'; 'unfocused' (clicked, the focus did not go to the field, nothing typed); or why it was not tried. */
export type Retyped = 'typed' | 'unfocused' | { skipped: string };
/**
 * How every set_field_value path ends: one read-back (readBackTyped, whole value) decides the result. A field that holds
 * the value is confirmed; one that shows it with more after it or in another format, or cannot be read, is a success
 * said to be NOT verified; any other text — or nothing, in a field that can be read — is a failure that says what the
 * field shows. Reads `named` (the field a native set wrote to), or without it the focused field (where the value was
 * typed).
 *
 * `retry`: the direct set wrote to `named` and had NO effect — the field is still empty, or holds exactly what it held
 * `before` the set (a web field can ignore a value set through accessibility). `type` is then called ONCE to type the
 * value into the field instead; when it did ('typed') the field is read again and the result names that path. Any other
 * mismatch (a reformat, other text) stays a failure, and a field that cannot be read (a password field) is never typed into.
 */
export async function setResult(
  platform: Pick<PlatformAdapter, 'getFocusedElement' | 'invokeElement'>, value: string, label: string, how: string,
  named?: { name: string; controlType?: string; processId?: number },
  retry?: { before?: string; type: () => Promise<Retyped> },
  focusBefore?: FieldRead | null,
): Promise<{ success: boolean; text: string; targetLabel: string }> {
  const read = () => readBackTyped(async () => {
    if (!named) return platform.getFocusedElement();
    return fieldRead(await platform.invokeElement({ ...named, action: 'get-value' }));
  }, value, { whole: true });
  let rb = await read();
  // The set changed the field that had the focus, not the named one (WebKit sets the focused field): a failure that
  // says so, never ✓ (the named field may show the value too, typed after), and no typing on top of it.
  const other = named && rb.result !== 'match' ? await tookValue(platform, named.name, focusBefore, value) : undefined;
  if (other) {
    const cut = (s: string) => quoteScreenText(s.length > 80 ? `${s.slice(0, 79)}…` : s);
    return {
      success: false,
      text: `Set ${quoteScreenText(label)} failed: the value went into ${quoteScreenText(other.name)} (the field that had the keyboard focus), not ${quoteScreenText(label)} — ${quoteScreenText(other.name)} now shows ${cut(other.value)}, ${quoteScreenText(label)} shows ${cut(rb.value ?? '')}. Put ${quoteScreenText(other.name)} back if it should not hold this, then click ${quoteScreenText(label)} and set it again.`,
      targetLabel: label,
    };
  }
  let retyped: Retyped | undefined;
  const noEffect = rb.result === 'mismatch' && (!rb.value || (retry?.before !== undefined && flat(retry.before) === rb.value));
  if (named && retry && noEffect) {
    retyped = await retry.type();
    if (retyped === 'typed') rb = await read();
  }
  return { ...setVerdict(rb, value, label, how, retyped), targetLabel: label };
}

/**
 * The field that had the keyboard focus before a set on `name` — another field — and now holds the value, which it did
 * not before: the set went there. Undefined when the focus was on the named field, on nothing with a name, or the
 * focused field did not change.
 */
async function tookValue(
  platform: Pick<PlatformAdapter, 'getFocusedElement'>, name: string, before: FieldRead | null | undefined, value: string,
): Promise<{ name: string; value: string } | undefined> {
  const was = before?.name?.trim();
  if (!was || before?.secure || flat(was).toLowerCase() === flat(name).toLowerCase() || !flat(value)) return undefined;
  const now = await (async () => platform.getFocusedElement())().catch(() => null);
  if (!now || flat(String(now.name ?? '')).toLowerCase() !== flat(was).toLowerCase() || typeof now.value !== 'string') return undefined;
  const shown = flat(now.value);
  return shown !== flat(before?.value ?? '') && shown.includes(flat(value)) ? { name: was, value: now.value } : undefined;
}

/**
 * The words every set ends with, from its one read-back (readBackTyped, whole value): confirmed, NOT verified, or a failure
 * that says what the field shows. Also how a browser type (a CDP fill, #399) ends: it replaces the field's text too.
 */
export function setVerdict(
  rb: { result: ReadBack; value?: string }, value: string, label: string, how: string, retyped?: Retyped,
): { success: boolean; text: string } {
  const typed = retyped === 'typed';
  const set = `${quoteScreenText(label)} = ${value.length} chars${how}${typed ? ' (set via keys after the direct set had no effect)' : ''}`;
  const cut = (s: string) => quoteScreenText(s.length > 80 ? `${s.slice(0, 79)}…` : s);
  const shows = `the field shows ${cut(rb.value ?? '')}`;
  const alsoTyped = typed ? ' Typing it into the field (select-all + keys) after the direct set did not change that.'
    : retyped === 'unfocused' ? ' To type it instead, the field was clicked, but could not focus the field to type into it; nothing was typed.'
    : typeof retyped === 'object' ? ` It was not typed into the field instead: ${retyped.skipped}.` : '';
  switch (rb.result) {
    case 'match': return { success: true, text: `Set (read back ✓) ${set}` };
    case 'unknown': return { success: true, text: `Set ${set} — the field could not be read back: NOT verified. Read it to check.` };
    case 'suffix': return { success: true, text: `Set ${set} — ${shows}, which may be the value in another format, or with a suggestion or old text after it: NOT verified.` };
    default: return {
      success: false,
      text: rb.value
        ? `Set ${quoteScreenText(label)} failed: ${shows}, not the value asked for (${cut(value)}) — its old text was not replaced, or the field rewrote it.${alsoTyped}`
        : `Set ${quoteScreenText(label)} failed: the field still shows nothing, not the value asked for (${cut(value)}) — the set had no effect.${alsoTyped}`,
    };
  }
}
