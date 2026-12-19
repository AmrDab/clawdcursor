/**
 * Smart tools — high-level name-based interaction for blind agents.
 *
 * These tools let MCP clients interact with the desktop WITHOUT needing
 * screenshots or coordinate math.
 *
 * Perception order: OCR first (primary), a11y tree in parallel (supplement).
 * If combined OCR+a11y can't handle it → CDP fallback → fail.
 * Vision is never called from here — that's the caller's last resort.
 *
 * Key design: NO coordinate conversion needed by the caller.
 */

import type { ToolDefinition, ToolContext } from './types';
import { ocrEngine } from '../platform/ocr-engine';
import { screenLockedMessage } from '../platform/mac-ax';
import { getBrowserProcessNames } from '../platform/browser-config';
import { ocrPointToClickPoint, windowOcrRegion } from '../platform/coord-scale';
import { pasteChoice, CLIPBOARD_HELD_REFUSAL, waitForPaste, writeClipboardVerified, readBackTyped, typesAsKeys, EMPTY_AFTER_TYPING, selectAllScope } from './paste-guard';
import { wrapUntrustedScreenContent, screenJson, quoteScreenText } from '../core/untrusted-screen-content';
import { ensureVisible } from '../core/sense/ui-map-visible';
import { locateFieldByLabel } from '../core/sense/ui-map-field';
import { unguarded } from '../platform/pointer-guard';
import { isGuardRefusal } from '../core/control';
import { foreignWindowRefusal } from './click-owner';
import { wakeForNameSearch } from './name-search-help';
import { untrusted, missText, structuredMissFields, targetOf, targetText } from '../core/miss-text';
import { exactNamesOnly, noteInexact, sameName } from '../core/exact-names';


/** What to do after a smart_click that found no target: read the text on screen, retry with the exact label. In granular names;
 *  the compact surface renames them (compact.ts renameJsonAdvice: a JSON result skips the result line and the prose rewrite). */
export const SMART_MISS_NEXT =
  'ocr_read_screen lists the text on screen with positions; retry smart_click with the exact label. desktop_screenshot only if the target has no text.';

/** Spoken names of calculator keys (Windows names, macOS AX identifiers). */
const KEY_NAME_ALIASES: Record<string, string[]> = {
  '0': ['Zero'], '1': ['One'], '2': ['Two'], '3': ['Three'], '4': ['Four'],
  '5': ['Five'], '6': ['Six'], '7': ['Seven'], '8': ['Eight'], '9': ['Nine'],
  '+': ['Plus', 'Add'], '-': ['Minus', 'Subtract'], '−': ['Minus', 'Subtract'],
  '*': ['Multiply by', 'Multiply'], '×': ['Multiply by', 'Multiply'], 'x': ['Multiply by', 'Multiply'],
  '/': ['Divide by', 'Divide'], '÷': ['Divide by', 'Divide'],
  '=': ['Equals'], '.': ['Decimal separator', 'Decimal'], ',': ['Decimal separator', 'Decimal'],
  '%': ['Percent'],
};

/**
 * An act by name, on the platform's own route where there is one: a window message first, then the element's pattern with
 * the user's window put back (windows.ts invokeElement). Only with no platform does it fall to the legacy accessibility
 * bridge, which has neither. The reply is in the shape the callers read: `clickPoint` for an element that refused the act,
 * the miss's reason and list, and the element acted on, at the top level.
 */
type ByNameQuery = { name?: string; processId?: number; action: 'click' | 'focus'; within?: string };
type ByNameResult = { success: boolean; clickPoint?: { x: number; y: number }; target?: unknown } & Record<string, unknown>;
async function invokeByName(ctx: ToolContext, query: ByNameQuery): Promise<ByNameResult> {
  if (!ctx.platform?.invokeElement) return ctx.a11y.invokeElement(query);
  const res = await ctx.platform.invokeElement(query);
  const b = res.bounds;
  return {
    success: res.success,
    ...(res.data ? { data: res.data } : {}),
    ...(typeof res.data?.error === 'string' ? { error: res.data.error } : {}),
    ...structuredMissFields(res.data),
    ...(res.data?.target ? { target: res.data.target } : {}),
    ...(!res.success && b ? { clickPoint: { x: b.x + Math.floor(b.width / 2), y: b.y + Math.floor(b.height / 2) } } : {}),
  };
}

/** The one element that only CONTAINS the name asked for ("What's New" for "New"), when the reply lists exactly one. */
function soleInexactName(r: Record<string, unknown>): string | undefined {
  const miss = structuredMissFields(r);
  const list = miss.candidates as Array<{ name?: string }> | undefined;
  if (miss.reason !== 'ambiguous' || miss.inexact !== true || miss.minimized === true || list?.length !== 1) return undefined;
  const name = list[0].name;
  // A name cut at the list's bound is not the whole name: asking for it would name another element.
  return name && name.length < 80 ? name : undefined;
}

/**
 * The page's name when the focus is on a web page itself, not in the field `target` names; null otherwise. A page named
 * like the target is what was asked for, and one with no name is not judged. macOS reports a web page (AXWebArea) as
 * "Document" (mac-ax.ts) and a text view as "Edit", so there a Document is a page (Mac, 2026-11-17: Chrome's page read as
 * "Document", and the text still went to it). Elsewhere a Document is also a text editor's (Notepad, Word), where typed
 * text goes: only a WebArea is judged. `platform`: the adapter's; none, none judged by that rule.
 */
export function focusStayedOnPage(el: { name?: string; controlType?: string } | null | undefined, target: string, platform?: string): string | null {
  const role = String(el?.controlType ?? '').replace(/^AX/, '').toLowerCase();
  if (!el || !(role === 'webarea' || (platform === 'darwin' && role === 'document'))) return null;
  const lc = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const n = lc(el.name), t = lc(target);
  return n === '' || n.includes(t) || t.includes(n) ? null : el.name!;
}

/** Control types that take typed text, across UIA / AX / AT-SPI names. */
const EDITABLE_TYPE = /edit|entry|textfield|textarea|text field|text area|combo|password|document/i;

// ── Known apps with empty accessibility trees ──
// These apps expose no useful UIA nodes — skip a11y, go straight to OCR.
const EMPTY_A11Y_APPS = new Set([
  'windowsterminal', 'terminal', 'wt', 'alacritty', 'wezterm',
  'hyper', 'mintty', 'conhost',
]);


export function getSmartTools(): ToolDefinition[] {
  return [
    // ─── smart_read ──────────────────────────────────────────────────────
    {
      name: 'smart_read',
      description:
        'Read text from the screen with automatic fallback. ' +
        'OCR-first pipeline: runs OCR (primary) and a11y tree (supplement) in parallel. ' +
        'Returns structured text without needing a screenshot. Use this as your primary perception tool.',
      parameters: {
        scope: {
          type: 'string',
          description: 'Read scope: "focused" for focused element, "window" for active window, "screen" for full screen',
          required: false,
          enum: ['focused', 'window', 'screen'],
        },
        target: {
          type: 'string',
          description: 'Element name to read from specifically. Alias: "name".',
          required: false,
        },
        name: {
          type: 'string',
          description: 'Alias for "target".',
          required: false,
        },
        processId: {
          type: 'number',
          description: 'Limit to specific process',
          required: false,
        },
      },
      category: 'perception',
      safetyTier: 0,
      handler: async (params, ctx) => {
        await ctx.ensureInitialized();
        const lockedMsg = await screenLockedMessage();
        if (lockedMsg) return { text: lockedMsg, isError: true };
        const scope = (params.scope as string) || 'window';
        const target = (params.target ?? params.name) as string | undefined;
        const processId = params.processId as number | undefined;

        // ── Focused element read (shortcut — no OCR needed) ──
        if (scope === 'focused') {
          try {
            const el = await ctx.a11y.getFocusedElement();
            if (el) {
              return {
                text: `[via UI Automation focused element]\n${wrapUntrustedScreenContent(JSON.stringify(el, null, 2))}`,
              };
            }
          } catch { /* fall through */ }
        }

        // ── Target-specific read (a11y search — precise) ──
        if (target) {
          try {
            const elements = await ctx.a11y.findElement({ name: target, processId });
            if (elements?.length) {
              const lines = elements.slice(0, 10).map((el: any) =>
                `[${el.controlType}] ${quoteScreenText(String(el.name ?? ''))} id:${quoteScreenText(String(el.automationId ?? ''))} @${el.bounds.x},${el.bounds.y} ` +
                `${el.bounds.width}x${el.bounds.height}` +
                (el.value ? ` value=${quoteScreenText(String(el.value))}` : '') +
                (el.isEnabled === false ? ' DISABLED' : '')
              );
              return { text: `[via UI Automation search]\n${wrapUntrustedScreenContent(lines.join('\n'))}` };
            }
          } catch { /* fall through */ }
        }

        // ── OCR + a11y in parallel (OCR is primary, a11y supplements) ──
        const activeWin = await ctx.a11y.getActiveWindow().catch(() => null);
        const appName = activeWin?.processName?.toLowerCase() || '';
        const hasA11y = !EMPTY_A11Y_APPS.has(appName);

        const ocrPromise = (async () => {
          try {
            const engine = ocrEngine();
            if (!engine.isAvailable()) return null;
            const result = await engine.recognizeScreen();
            if (result.elements.length === 0) return null;

            const lines = new Map<number, typeof result.elements>();
            for (const el of result.elements) {
              const lineEls = lines.get(el.line) ?? [];
              lineEls.push(el);
              lines.set(el.line, lineEls);
            }
            const ocrLines: string[] = [];
            for (const [, lineEls] of [...lines.entries()].sort((a, b) => a[0] - b[0])) {
              ocrLines.push(lineEls.sort((a, b) => a.x - b.x).map(el => el.text).join(' '));
            }
            return { text: ocrLines.join('\n'), count: result.elements.length, ms: result.durationMs };
          } catch { return null; }
        })();

        const a11yPromise = (async () => {
          if (!hasA11y || scope === 'screen') return null;
          try {
            const active = processId ?? activeWin?.processId;
            const context = await ctx.a11y.getScreenContext(active, false);
            if (context && context.length > 50) return context;
          } catch { /* */ }
          return null;
        })();

        const [ocrResult, a11yResult] = await Promise.all([ocrPromise, a11yPromise]);

        if (ocrResult) {
          const a11ySuffix = a11yResult
            ? `\n\n=== A11Y TREE (supplement) ===\n${wrapUntrustedScreenContent(a11yResult)}`
            : '';
          return {
            text: `[via OCR — ${ocrResult.count} lines, ${ocrResult.ms}ms]\n${wrapUntrustedScreenContent(ocrResult.text)}${a11ySuffix}`,
          };
        }

        if (a11yResult) {
          return { text: `[via UI Automation active window]\n${wrapUntrustedScreenContent(a11yResult)}` };
        }

        // ── CDP fallback (browser content) ──
        try {
          if (await ctx.cdp.isConnected()) {
            const page = ctx.cdp.getPage();
            if (page) {
              const title = await page.title().catch(() => '');
              const text = await ctx.cdp.readText('body', 5000).catch(() => '');   // page + same-origin iframes, like browser read_text
              if (text) {
                return { text: `[via CDP — ${quoteScreenText(title)}]\n${wrapUntrustedScreenContent(text)}` };
              }
            }
          }
        } catch { /* fall through */ }

        return { text: '(could not read screen via any method)', isError: true };
      },
    },

    // ─── smart_click ─────────────────────────────────────────────────────
    {
      name: 'smart_click',
      description:
        'Click a UI element by its visible name — works even where the accessibility tree is empty ' +
        '(web pages, canvas apps): an a11y invoke and an OCR text match run in parallel and the first to ' +
        'succeed wins; CDP is the last fallback. No screenshot or coordinate math needed — just the element text. ' +
        'For an element the tree already names, `invoke` is the most direct.',
      parameters: {
        target: {
          type: 'string',
          description: 'Element name/text to click (e.g., "Send", "Submit", "New Email"). Alias: "name".',
          required: false,
        },
        name: {
          type: 'string',
          description: 'Alias for "target" — the rest of the accessibility surface uses "name".',
          required: false,
        },
        processId: {
          type: 'number',
          description: 'Limit search to a specific process. OCR matches outside the window of that process are refused, never clicked.',
          required: false,
        },
        within: {
          type: 'string',
          description: 'Of several elements with that name, the one inside the window or dialog of this name (as an ambiguous list names it). Accessibility only: OCR and the browser fallback cannot tell windows apart and are not tried.',
          required: false,
        },
        timeout: {
          type: 'number',
          description: 'Max time in ms (default 5000)',
          required: false,
        },
      },
      category: 'orchestration',
      safetyTier: 1,
      handler: async (params, ctx) => {
        await ctx.ensureInitialized();
        const target = (params.target ?? params.name) as string;
        if (!target || typeof target !== 'string' || target.trim() === '') {
          return { text: 'smart_click: "target" (alias "name") is required — the element text to click, e.g. "Send".', isError: true };
        }
        // A locked Mac reads as an empty screen to OCR and as "not found" to the tree: say what is wrong, don't search.
        const lockedMsg = await screenLockedMessage();
        if (lockedMsg) return { text: JSON.stringify({ error: 'screen_locked', reason: lockedMsg, target, tried: [] }), isError: true };
        const processId = params.processId as number | undefined;
        const within = typeof params.within === 'string' && params.within.trim() ? params.within.trim() : undefined;
        const timeoutMs = (params.timeout as number) || 10000;
        const attempted: string[] = [];

        // Deadline-aware budget. Each fallback checks `remaining()` BEFORE
        // starting an expensive operation. If <500ms remain we skip and
        // record a `deadline_exceeded_before_*` entry so the outer wall-clock
        // timeout never fires mid-fallback and discards diagnostic state.
        // See issue #101: bare `Promise.race` swallowed the inner work's
        // candidates[] / attempted[] arrays whenever it lost the race.
        const startedAt = Date.now();
        const deadline = startedAt + timeoutMs;
        const remaining = () => Math.max(0, deadline - Date.now());
        const MIN_BUDGET_MS = 500;

        // Structured candidate evidence — populated as each subsystem reports
        // what it saw (e.g. OCR matched the text but the click didn't take).
        // Surfaces in the JSON failure payload so callers can debug WHY a
        // click missed, not just THAT it missed.
        type Candidate = {
          source: 'ocr' | 'a11y' | 'cdp';
          text: string;
          bounds: { x: number; y: number; w: number; h: number };
          confidence: number | null;
        };
        const candidates: Candidate[] = [];

        const buildFailure = (
          error: 'no_clickable_target' | 'deadline_exceeded',
          reason: string,
        ) => {
          const payload = {
            error,
            reason,
            target,
            candidates,
            tried: attempted,
            elapsedMs: Date.now() - startedAt,
            // A raw JSON result skips the result line, so the next step is a field of its own.
            next: SMART_MISS_NEXT,
          };
          return { text: screenJson(payload), isError: true };
        };

        const activeWin = await ctx.a11y.getActiveWindow().catch(() => null);
        const appName = activeWin?.processName?.toLowerCase() || '';
        const isBrowser = getBrowserProcessNames().includes(appName);
        const emptyA11y = EMPTY_A11Y_APPS.has(appName);

        // The window an OCR match must fall in: the caller's process when one is
        // named (live macOS: processId=Calculator, yet the menu-bar clock was
        // clicked), else the focused window.
        let scopeWin: { title?: string; processName?: string; bounds?: { x: number; y: number; width: number; height: number } } | null = activeWin;
        if (processId && activeWin?.processId !== processId) {
          const wins: Array<{ processId: number; title?: string; processName?: string; isMinimized?: boolean; bounds: { x: number; y: number; width: number; height: number } }> =
            await Promise.resolve(ctx.a11y.getWindows?.(true)).catch(() => []) ?? [];
          scopeWin = wins
            .filter(w => w.processId === processId && !w.isMinimized && w.bounds?.width > 0 && w.bounds?.height > 0)
            .sort((a, b) => b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height)[0] ?? null;
        }
        // Set when OCR matched only outside the caller's window and was refused.
        let ocrRefused = false;
        // A click point in another app's window (a system dialog on top of the target) is refused, not clicked.
        const clickTargetPid = processId || activeWin?.processId;
        // The focused window when it is the target, else the caller's window found above.
        const targetWin = activeWin && activeWin.processId === clickTargetPid ? activeWin : processId ? scopeWin : null;
        const clickTargetName = targetWin
          ? (targetWin.title ? `${quoteScreenText(targetWin.title)} (${targetWin.processName || 'process ' + clickTargetPid})` : targetWin.processName)
          : undefined;
        const foreignRefusal = (x: number, y: number, label: string) =>
          foreignWindowRefusal(ctx.platform, x, y, clickTargetPid, label, clickTargetName);

        // ── Step 1: OCR + a11y in parallel ──
        // OCR finds text coordinates, a11y tries invoke — a successful invoke wins over an OCR match.

        type OcrHit = { x: number; y: number; text: string; warning?: string; bounds: { x: number; y: number; w: number; h: number }; confidence: number | null; sentence?: string };
        // Why OCR gave no target, for the failure report: "no match" alone hid
        // whether OCR failed, read nothing, or read text that didn't match.
        let ocrDiag: string | null = null;
        const ocrPromise: Promise<OcrHit | null> = (async (): Promise<OcrHit | null> => {
          // OCR reads text, not windows: it cannot honour `within`.
          if (within) { ocrDiag = 'ocr: not tried (within names a window or dialog, which OCR cannot tell apart)'; return null; }
          try {
            const engine = ocrEngine();
            if (!engine.isAvailable()) { ocrDiag = 'ocr: engine unavailable'; return null; }
            const result = await engine.recognizeScreen();
            const wordsRead = result.elements?.length ?? 0;
            ocrDiag = wordsRead === 0 ? 'ocr: read no text on screen' : `ocr: read ${wordsRead} words, none matched`;

            // Pick best OCR candidate from a (possibly filtered) subset.
            // Builds n-grams from adjacent same-line tokens so a multi-word
            // target like "begin exam" matches the actual button (whose OCR
            // output is two adjacent tokens "begin" + "exam") rather than the
            // first stray occurrence of one of those words in unrelated
            // instructional text. Returns null if no candidate clears 0.5.
            const norm = (s: string) => s.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
            const targetNorm = norm(target);
            const targetWords = targetNorm.split(' ').filter(Boolean);
            const targetWordSet = new Set(targetWords);
            // A short or numeric target ("1", "OK", "50") is a whole token or
            // nothing: "1" inside the menu-bar clock's "14" scored 0.45 and was
            // clicked (live macOS 2026-10-15).
            const wholeTokenOnly = targetNorm.length <= 2 || /^[\d ]+$/.test(targetNorm);

            const pickBest = (cands: typeof result.elements) => {
              const lineMap = new Map<number, typeof cands>();
              for (const el of cands) {
                if (!el.text) continue;
                const arr = lineMap.get(el.line) ?? [] as typeof cands;
                arr.push(el);
                lineMap.set(el.line, arr);
              }

              let bestMatch: typeof cands[number] | null = null;
              let bestScore = 0;
              let bestSentence: string | undefined;

              const scorePhrase = (phrase: string, tokenCount: number) => {
                if (!phrase) return 0;
                if (phrase === targetNorm) return 1.0;
                if (wholeTokenOnly) return 0;
                // A single-character token can never claim a multi-char target.
                // OCR routinely emits stray 1-char fragments ("O", "x", "|"),
                // and the substring rule below scores "O" vs "OK" at
                // min(1,2)/max(1,2)*0.9 = 0.45 — above the 0.4 floor. Live
                // regression 2026-06-06: smart_click("OK") on a discard-draft
                // dialog clicked a stray "O" near the taskbar instead.
                if (phrase.length === 1 && targetNorm.length > 1) return 0;
                // Nor can a 2-char FRAGMENT of a longer target: "in" inside
                // "sin" scored 0.6 and smart_click("sin") clicked an "in" in
                // another window while xcalc's key went unread (VM 2026-10-15).
                if (phrase.length === 2 && targetNorm.length > 2 && targetNorm.includes(phrase)) return 0;
                let raw: number;
                if (phrase.includes(targetNorm) || targetNorm.includes(phrase)) {
                  raw = Math.min(phrase.length, targetNorm.length) / Math.max(phrase.length, targetNorm.length) * 0.9;
                } else {
                  // Token-overlap fallback (handles transposed / partial matches)
                  const phraseWords = phrase.split(' ').filter(Boolean);
                  if (!phraseWords.length) return 0;
                  // Coverage counts DISTINCT target words present. Counting
                  // phrase tokens let a repeat stand in for a missing word:
                  // "Row Row" covered 2/2 of "Row 50" and the wrong row was
                  // clicked (live, 2026-10).
                  const phraseWordSet = new Set(phraseWords);
                  const overlap = [...targetWordSet].filter(w => phraseWordSet.has(w)).length;
                  const cov = overlap / targetWordSet.size;
                  // OCR dropped ONE word of a 3+ word label (live macOS: "Make
                  // Plain Text" read as "Make … Text"): the rest present in
                  // order, first and last words intact. Below a full match.
                  let ti = 0;
                  for (const w of phraseWords) { while (ti < targetWords.length && targetWords[ti] !== w) ti++; ti++; }
                  const droppedOne = targetWords.length >= 3 && phraseWords.length === targetWords.length - 1
                    && phraseWords[0] === targetWords[0] && phraseWords[phraseWords.length - 1] === targetWords[targetWords.length - 1]
                    && ti <= targetWords.length;
                  if (cov >= 1) raw = 0.85;
                  else if (droppedOne) raw = 0.6;
                  else if (cov >= 0.5) raw = 0.5 * cov;
                  else return 0;
                }
                // Penalize a SINGLE token claiming to match a MULTI-WORD target
                // (the exact failure mode that mis-clicked "begin" in instruction
                // text instead of the actual "begin exam" button).
                if (targetWords.length > 1 && tokenCount === 1 && raw < 0.95) raw *= 0.55;
                return raw;
              };

              const recordCandidate = (span: typeof cands, score: number) => {
                if (score <= bestScore) return;
                bestScore = score;
                // Synthesize a virtual element covering the full n-gram bounds
                // so the click lands at its visual centroid, not the first token.
                const minX = Math.min(...span.map(t => t.x));
                const minY = Math.min(...span.map(t => t.y));
                const maxX = Math.max(...span.map(t => t.x + t.width));
                const maxY = Math.max(...span.map(t => t.y + t.height));
                const head = span[0];
                bestMatch = {
                  ...head,
                  text: span.map(t => t.text).join(' '),
                  x: minX,
                  y: minY,
                  width: maxX - minX,
                  height: maxY - minY,
                  // None when the engine gives none (Windows) — averaging in 0s made the phrase look unreadable.
                  confidence: span.every(t => t.confidence === undefined)
                    ? undefined : span.reduce((a, t) => a + (t.confidence ?? 1), 0) / span.length,
                };
              };

              const MAX_N = Math.min(8, targetWords.length + 2);
              // Two tokens belong to one visual chunk (a phrase) unless a big
              // horizontal gap separates them.
              const joined = (a: typeof cands[number], b: typeof cands[number]) =>
                b.x - (a.x + a.width) <= Math.max(a.height * 1.5, 30);
              for (const lineToks of lineMap.values()) {
                const sorted = [...lineToks].sort((a, b) => a.x - b.x);
                for (let i = 0; i < sorted.length; i++) {
                  for (let n = 1; n <= MAX_N && i + n <= sorted.length; n++) {
                    const span = sorted.slice(i, i + n);
                    let contiguous = true;
                    for (let k = 1; k < span.length; k++) {
                      if (!joined(span[k - 1], span[k])) { contiguous = false; break; }
                    }
                    if (!contiguous) continue;
                    const phrase = norm(span.map(t => t.text).join(' '));
                    let score = scorePhrase(phrase, span.length);
                    // A span that is only PART of a longer phrase ("Save" inside
                    // the title "Save as") ranks below the same text standing
                    // alone, the way a button label does. Live 2026-10-14:
                    // smart_click("Save") on Notepad's Save as dialog tied the
                    // title's "Save" with the button's and clicked the title.
                    const inPhrase = (i > 0 && joined(sorted[i - 1], span[0]))
                      || (i + n < sorted.length && joined(span[n - 1], sorted[i + n]));
                    if (inPhrase) score *= 0.95;
                    if (score > bestScore) {
                      recordCandidate(span, score);
                      // Inside a SENTENCE (2+ more words in the same visual
                      // chunk): that is running text, not a control's label.
                      let l = i, r = i + n - 1;
                      while (l > 0 && joined(sorted[l - 1], sorted[l])) l--;
                      while (r + 1 < sorted.length && joined(sorted[r], sorted[r + 1])) r++;
                      bestSentence = r - l + 1 >= n + 2 ? sorted.slice(l, r + 1).map(t => t.text).join(' ') : undefined;
                    }
                  }
                }
              }
              return bestMatch && bestScore >= 0.4 ? { match: bestMatch, score: bestScore, sentence: bestSentence } : null;
            };

            // Prefer matches inside the focused window's bounds — full-screen OCR can
            // see text in background windows (e.g. Outlook visible behind a "Pick an
            // account" dialog showing the same email). Only widen to the full screen
            // when the foreground window has no match. See issue #71.
            // Window bounds are screen coordinates (points on macOS), OCR is
            // physical pixels: compare in OCR space, or on a Retina Mac the
            // window's own text never counts as inside it.
            const winBounds = windowOcrRegion(scopeWin?.bounds, ctx.desktop.getDpiRatio?.() || 1, process.platform);
            let pick: { match: typeof result.elements[number]; score: number; sentence?: string } | null = null;
            let warning: string | undefined;

            if (winBounds) {
              const inWindow = result.elements.filter(el => {
                const cx = el.x + el.width / 2;
                const cy = el.y + el.height / 2;
                return cx >= winBounds.x && cx < winBounds.x + winBounds.width &&
                       cy >= winBounds.y && cy < winBounds.y + winBounds.height;
              });
              pick = pickBest(inWindow);
            }

            // The caller scoped the click to a process: a match anywhere else is
            // refused, never clicked with a warning.
            if (!pick && processId) {
              const outside = pickBest(result.elements) as { match: typeof result.elements[number] } | null;
              ocrRefused = !!outside;
              ocrDiag = !winBounds
                ? `ocr: no visible window for process ${processId}, so no OCR click was made`
                : outside
                  ? `ocr: "${outside.match.text}" matched only outside the window of process ${processId}; refused, nothing clicked`
                  : `ocr: read ${wordsRead} words, none matched inside the window of process ${processId}`;
              return null;
            }
            // Fall through to full-screen only if foreground produced nothing.
            // Annotate the response so the caller has a signal that the click may
            // have landed in a background window.
            if (!pick) {
              pick = pickBest(result.elements);
              if (pick && winBounds) {
                warning = 'matched outside focused window';
              }
            }

            if (!pick) return null;
            const m = pick.match;
            // A step of a batch (core/exact-names.ts): only text that IS the label is clicked, never text that holds it or
            // shares words with it. The whole label always outranks those, so a partial best means it is not on screen.
            if (exactNamesOnly() && norm(m.text) !== targetNorm) {
              noteInexact(target, [m.text]);
              ocrDiag = `ocr: no text on screen is exactly the label; the closest, ${quoteScreenText(m.text)}, only partly matches, so nothing was clicked`;
              return null;
            }
            return {
              x: m.x + Math.round(m.width / 2),
              y: m.y + Math.round(m.height / 2),
              text: m.text,
              warning,
              bounds: { x: m.x, y: m.y, w: m.width, h: m.height },
              confidence: typeof (m as any).confidence === 'number' ? (m as any).confidence : null,
              sentence: pick.sentence,
            };
          } catch (err) {
            ocrDiag = `ocr: failed (${err instanceof Error ? err.message.slice(0, 80) : String(err)})`;
            return null;
          }
        })();

        type A11yHit =
          | { method: 'invoke'; pending?: boolean; lateInvokeError?: string; target?: unknown }
          | { method: 'bounds'; clickPoint: { x: number; y: number }; bounds?: { x: number; y: number; w: number; h: number }; text?: string };
        let guardRefusal: string | null = null;
        // Several visible elements have the name (the bridge's reason "ambiguous"): the call's answer is the list.
        let ambiguous: string | null = null;
        const a11yPromise: Promise<A11yHit | null> = (async (): Promise<A11yHit | null> => {
          if (emptyA11y) return null;
          try {
            await wakeForNameSearch({ getActiveWindow: async () => activeWin }, processId);
            const aliases = KEY_NAME_ALIASES[target.trim().toLowerCase()] ?? [];
            // The Windows bridge THROWS on "not found" (others return a miss):
            // with key-name aliases to try, treat that as a miss, not the end.
            let result = await invokeByName(ctx, {
              name: target,
              processId: processId || activeWin?.processId,
              action: 'click',
              within,
            }).catch((err: unknown) => {
              if (aliases.length && /not found/i.test(err instanceof Error ? err.message : String(err))) return { success: false } as ByNameResult;
              throw err;
            });
            // Calculator keys are named in words ("One", "Multiply by", AX
            // identifier "One" on macOS), and OCR rarely reads a lone digit on
            // a button: try the spoken names before giving up.
            for (const alias of aliases) {
              if (result.success || result.clickPoint) break;
              result = await invokeByName(ctx, { name: alias, processId: processId || activeWin?.processId, action: 'click', within })
                .catch(() => result);
            }
            // Exactly one element only contains the name ("What's New" for "New"): press it by its full name and say so in
            // the reply. Several stay AMBIGUOUS below, and a value is never set on a partial match (smart_type is strict).
            // Not as a step of a batch: there the caller cannot read the reply before its next step runs (core/exact-names.ts).
            const sole = result.success || result.clickPoint || exactNamesOnly() ? undefined : soleInexactName(result);
            if (sole) {
              result = await invokeByName(ctx, { name: sole, processId: processId || activeWin?.processId, action: 'click', within })
                .catch(() => result);
            }
            if (result.success) {
              const data = (result as any).data;
              const pressed = targetOf(result.target);
              const how = sole && sole.toLowerCase().startsWith(target.trim().toLowerCase()) ? 'prefix' : 'substring';
              return {
                method: 'invoke', pending: data?.pending === true,
                lateInvokeError: typeof data?.lateInvokeError === 'string' ? data.lateInvokeError : undefined,
                target: sole ? { ...(pressed ?? { name: sole, controlType: '' }), match: how } : result.target,
              };
            }
            if (result.clickPoint) return { method: 'bounds', clickPoint: result.clickPoint };
            const miss = structuredMissFields(result);
            if (miss.reason === 'ambiguous') ambiguous = missText(miss);
            return null;
          } catch (err) {
            // The guard refused (stopped, foreground changed, an AI assistant in front): the call is refused, not a miss.
            if (isGuardRefusal(err)) { guardRefusal = err instanceof Error ? err.message : String(err); return null; }
            // Invocation threw (e.g. RPC error on UWP apps) — try to get bounds for coordinate fallback.
            // Not for a plain "not found": a second full-tree search finds
            // nothing either and doubled the wait (live macOS: 24 s).
            if (/not found/i.test(err instanceof Error ? err.message : String(err)) || remaining() < MIN_BUDGET_MS || within) return null;
            try {
              // The platform's find marks an element on no monitor offscreen: never a place to click.
              const query = { name: target, processId: processId || activeWin?.processId };
              const elements: Array<{ name: string; offscreen?: boolean; bounds: { x: number; y: number; width: number; height: number } }> =
                ctx.platform?.findElements ? await ctx.platform.findElements(query) : await ctx.a11y.findElement(query);
              // find matches a name that only contains the target: a step of a batch clicks none of those.
              const named = exactNamesOnly() ? (elements ?? []).filter(e => sameName(e.name, target)) : elements;
              if (named?.length) {
                const el = named.find(e => !e.offscreen) ?? named[0];
                if (!el.offscreen && el.bounds?.width > 0) {
                  const cx = el.bounds.x + Math.floor(el.bounds.width / 2);
                  const cy = el.bounds.y + Math.floor(el.bounds.height / 2);
                  return {
                    method: 'bounds',
                    clickPoint: { x: cx, y: cy },
                    bounds: { x: el.bounds.x, y: el.bounds.y, w: el.bounds.width, h: el.bounds.height },
                    text: el.name,
                  };
                }
              }
            } catch { /* fall through */ }
            return null;
          }
        })();

        // Wait for OCR + a11y in parallel, but bounded by the overall deadline.
        // If both subsystems hang we abandon them at the deadline rather than
        // letting an outer race fire — but we keep the diagnostic state we've
        // already collected.
        const parallelResult: { ocr: OcrHit | null; a11y: A11yHit | null; timedOut: boolean; ocrDone: boolean } = {
          ocr: null,
          a11y: null,
          timedOut: false,
          ocrDone: false,
        };
        // The a11y invoke IS the click (it presses the element), so its outcome
        // is always awaited — it carries its own bridge timeout. Abandoning it
        // reported failure while the press still landed a moment later (live
        // macOS 2026-10: deadline_exceeded, then "Row 50" got clicked). Only
        // the read-only OCR search is cut off at the deadline.
        await new Promise<void>((resolve) => {
          let a11yDone = false, ocrDone = false, expired = false;
          const check = () => { if (a11yDone && (ocrDone || expired)) resolve(); };
          const timer = setTimeout(() => {
            parallelResult.timedOut = true;
            expired = true;
            check();
          }, remaining());
          ocrPromise.then(r => { parallelResult.ocr = r; }, () => {}).finally(() => { ocrDone = true; parallelResult.ocrDone = true; check(); });
          a11yPromise.then(r => { parallelResult.a11y = r; }, () => {}).finally(() => { a11yDone = true; check(); });
          Promise.allSettled([ocrPromise, a11yPromise]).then(() => clearTimeout(timer));
        });
        if (guardRefusal && !parallelResult.a11y) return { text: guardRefusal as string, isError: true };
        // Not the OCR match in its place: that would be picking one of them in silence.
        if (ambiguous) return { text: `smart_click ${quoteScreenText(target)}: ${ambiguous as string}`, isError: true };
        const ocrMatch = parallelResult.ocr;
        const a11yResult = parallelResult.a11y;
        const parallelTimedOut = parallelResult.timedOut;
        // OCR finished inside the budget: its "no match" is the answer, even if
        // the a11y search (always awaited) ran past the deadline.
        const ocrCutOff = parallelTimedOut && !parallelResult.ocrDone;

        if (a11yResult && (a11yResult as any).method === 'invoke') {
          ctx.a11y.invalidateCache();
          const stillRunning = (a11yResult as { pending?: boolean }).pending
            ? ' The action is still running — a dialog probably opened; re-read the screen before the next step.' : '';
          const late = (a11yResult as { lateInvokeError?: string }).lateInvokeError;
          const lateNote = late ? ` Note: an earlier action that was still running later failed:\n${untrusted(late)}` : '';
          // The element pressed, by its own name and role (#376), not the name asked for.
          const pressed = targetText(targetOf((a11yResult as { target?: unknown }).target), target);
          return { text: `Clicked ${pressed} via UI Automation (invoke_element)${stillRunning}${lateNote}` };
        }

        // OCR found the element — coordinate click. OCR returns PHYSICAL
        // pixels on every OS; mouseClick's space differs by OS (see
        // ocrPointToClickPoint in coord-scale.ts).
        if (ocrMatch) {
          const m = ocrMatch as NonNullable<typeof ocrMatch>;
          // Record the OCR hit as a candidate even on the happy path —
          // if mouseClick throws below, the failure payload still shows
          // "OCR did find the text, the click itself failed".
          candidates.push({
            source: 'ocr',
            text: m.text,
            bounds: m.bounds,
            confidence: m.confidence,
          });
          const { x: cx, y: cy } = ocrPointToClickPoint(
            m.x, m.y, ctx.desktop.getDpiRatio?.() || 1, process.platform,
          );
          const ocrForeign = await foreignRefusal(cx, cy, m.text);
          if (ocrForeign) return { text: ocrForeign, isError: true };
          try {
            await ctx.desktop.mouseClick(cx, cy);
          } catch (err: any) {
            if (isGuardRefusal(err)) return { text: err.message, isError: true };
            attempted.push(`ocr_match_click_threw: ${err?.message?.substring(0, 80) || 'unknown'}`);
            return buildFailure('no_clickable_target', 'ocr_match_click_threw');
          }
          ctx.a11y.invalidateCache();
          const warningSuffix = m.warning ? `  [WARNING: ${m.warning} — verify with read_screen]` : '';
          // The match was a word inside running text, not a control's label
          // (live 2026-10-15: "Resume" in the pause pill's message, while OCR
          // never read the button). Check the click did something before
          // calling it a hit: re-read the screen text and the focused window.
          if (m.sentence) {
            await new Promise(r => setTimeout(r, 400));
            let changed: boolean | null = null;
            try {
              const eng = ocrEngine();
              eng.invalidateCache();
              const after = await eng.recognizeScreen();
              const awAfter = await ctx.a11y.getActiveWindow().catch(() => null);
              // Not a whole-screen text diff: a clock tick or OCR jitter elsewhere
              // reads as "changed" (live: the pause pill). Did the clicked text
              // itself go away, or did the focused window change?
              const flat = (s: string) => s.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
              changed = !flat(after.fullText ?? '').includes(flat(m.sentence))
                || (awAfter?.title ?? '') !== (activeWin?.title ?? '');
            } catch { /* unverifiable */ }
            const where = `the word inside the text ${quoteScreenText(m.sentence)}`;
            if (changed === false) {
              // The click WAS performed. Not an error: an error invites a second
              // click, which re-flips a toggle or double-submits (a checkbox whose
              // label is running text stays on screen after a real hit).
              return {
                text: `smart_click "${target}": clicked at ${cx},${cy}, but NOT confirmed — the only OCR match was ${where}, `
                  + `and nothing visible changed. It may be text rather than a control. Do NOT click it again blindly: `
                  + `check the state (accessibility state / read_screen), or find the real control by name (find / compile_ui).`,
              };
            }
            return { text: `Clicked "${target}" via OCR (matched ${quoteScreenText(m.text)} at ${cx},${cy}) — note: that is ${where}, `
              + `${changed ? 'and the screen changed after the click' : 'and the effect could not be verified'}; check the result.${warningSuffix}` };
          }
          return { text: `Clicked "${target}" via OCR (matched ${quoteScreenText(m.text)} at ${cx},${cy}${(cx !== m.x || cy !== m.y) ? ` — DPI-corrected from physical ${m.x},${m.y}` : ''})${warningSuffix}` };
        }

        if (a11yResult && (a11yResult as any).method === 'bounds') {
          const a = a11yResult as Extract<NonNullable<typeof a11yResult>, { method: 'bounds' }>;
          if (a.bounds) {
            candidates.push({
              source: 'a11y',
              text: a.text ?? target,
              bounds: a.bounds,
              confidence: null,
            });
          }
          const boundsForeign = await foreignRefusal(a.clickPoint.x, a.clickPoint.y, a.text ?? target);
          if (boundsForeign) return { text: boundsForeign, isError: true };
          try {
            await ctx.desktop.mouseClick(a.clickPoint.x, a.clickPoint.y);
          } catch (err: any) {
            if (isGuardRefusal(err)) return { text: err.message, isError: true };
            attempted.push(`a11y_bounds_click_threw: ${err?.message?.substring(0, 80) || 'unknown'}`);
            return buildFailure('no_clickable_target', 'a11y_bounds_click_threw');
          }
          ctx.a11y.invalidateCache();
          return { text: `Clicked "${target}" via a11y bounds (coordinate fallback at ${a.clickPoint.x},${a.clickPoint.y})` };
        }

        if (ocrCutOff) {
          attempted.push('deadline_exceeded_during_ocr_a11y_parallel');
        } else if (parallelTimedOut) {
          attempted.push(`UIA(invoke): search ran past the ${timeoutMs}ms budget`);
        }
        if (emptyA11y) {
          attempted.push(`UIA(skipped): app "${appName}" has known traits: emptyAxTree`);
        } else {
          attempted.push('UIA(invoke): element not found or not invocable');
        }
        attempted.push(ocrDiag ?? (ocrMatch === null ? 'ocr: no text match found' : 'ocr: unavailable'));
        // `within` is for the accessibility tree only: the browser fallback cannot tell windows apart either.
        if (within) {
          return { text: `smart_click ${quoteScreenText(target)} within ${quoteScreenText(within)}: element not found by accessibility in that window or dialog; OCR and the browser fallback cannot tell windows apart, so they were not tried.`, isError: true };
        }

        // ── Step 2: CDP click (browser content) ──
        // Deadline-gated so the outer wall-clock can't fire mid-evaluate.
        const cdpBudget = remaining();
        const cdpEligible = isBrowser || (cdpBudget >= MIN_BUDGET_MS &&
          await ctx.cdp.isConnected().catch(() => false));
        if (cdpBudget < MIN_BUDGET_MS) {
          attempted.push('deadline_exceeded_before_cdp');
        } else if (cdpEligible) {
          try {
            const connected = await ctx.cdp.isConnected();
            if (connected) {
              // The browser tool's own click by text: every frame of the page, iframes included (#398).
              const r = await ctx.cdp.clickByText(target, deadline);   // stops in time for the outer wall-clock (#101)
              if (r.success) {
                ctx.a11y.invalidateCache();
                return { text: `Clicked "${target}" via CDP (${r.method})${r.frame ? ` in iframe ${quoteScreenText(r.frame)}` : ''}` };
              }
              attempted.push(`CDP: ${r.error?.substring(0, 120)}`);
            } else {
              attempted.push('CDP: not connected');
            }
          } catch (err: any) {
            if (isGuardRefusal(err)) return { text: err.message, isError: true };
            attempted.push(`CDP: ${err.message?.substring(0, 80)}`);
          }
        } else {
          attempted.push(`CDP(skipped): foreground app "${appName}" is not a browser`);
        }

        // All methods failed. Choose the error code based on whether the
        // deadline ate any of our subsystems — if so the caller should retry
        // with a longer timeout; if not, the target is genuinely unfindable.
        const deadlineHit = ocrCutOff || (cdpBudget < MIN_BUDGET_MS && isBrowser);
        if (deadlineHit) {
          return buildFailure('deadline_exceeded', 'deadline_exceeded');
        }
        if (ocrRefused) return buildFailure('no_clickable_target', 'ocr_match_outside_target_window');
        return buildFailure('no_clickable_target', 'all_fallbacks_failed');
      },
    },

    // ─── smart_type ──────────────────────────────────────────────────────
    {
      name: 'smart_type',
      description:
        'Type text into a UI element. With a target, finds and focuses the element, then REPLACES its whole ' +
        'content (select-all, then paste) — pass mode:"append" to keep the content and type at the cursor. ' +
        'Without a target, types at the cursor of the focused element. ' +
        'Uses clipboard paste for reliability (no dropped characters).',
      parameters: {
        text: {
          type: 'string',
          description: 'The text to type',
          required: true,
        },
        target: {
          type: 'string',
          description: 'Element name to focus before typing (optional — types into currently focused element if omitted). Alias: "name".',
          required: false,
        },
        name: {
          type: 'string',
          description: 'Alias for "target".',
          required: false,
        },
        processId: {
          type: 'number',
          description: 'Limit search to a specific process',
          required: false,
        },
        mode: {
          type: 'string',
          description: '"replace" (default with a target): replace the field\'s text (select-all inside a one-line field only). A document or text area keeps its text and gets the text at the cursor unless "replace" is passed. "append": type at the cursor, keeping the content (default without a target).',
          required: false,
          enum: ['replace', 'append'],
        },
      },
      category: 'keyboard',
      safetyTier: 1,
      handler: async (params, ctx) => {
        await ctx.ensureInitialized();
        const text = params.text as string;
        const target = (params.target ?? params.name) as string | undefined;
        const processId = params.processId as number | undefined;
        // Setting a field means replacing it: macOS preselects only a file's base
        // name in a Save panel, so pasting there gave "name.txt.txt".
        const asked = params.mode === 'replace';
        let replace = asked || (params.mode !== 'append' && !!target);

        if (target) {
          let focused = false;
          // Why the field was found but not reached (could not scroll to it, ...): said in the error instead of "could not find".
          let whyNot: string | undefined;

          try {
            const activeWin = await ctx.a11y.getActiveWindow().catch(() => null);
            const appName = activeWin?.processName?.toLowerCase() || '';

            if (!EMPTY_A11Y_APPS.has(appName)) {
              // The Windows bridge throws on "not found" — e.g. when the name
              // matched only a label that can't take focus. Treat it as a miss
              // so the editable-element fallback below still runs.
              const result = await invokeByName(ctx, {
                name: target,
                processId: processId || activeWin?.processId,
                action: 'focus',
              }).catch((err: unknown) => {
                if (isGuardRefusal(err)) throw err;   // refused, not missed: the call says so
                return { success: false } as ByNameResult;
              });
              if (result.success) {
                focused = true;
              } else if (result.clickPoint) {
                // a11y coords match nut-js mouse coords directly
                await ctx.desktop.mouseClick(result.clickPoint.x, result.clickPoint.y);
                await new Promise(r => setTimeout(r, 100));
                focused = true;
              } else {
                // A label and its field often share the name ("First name"):
                // the first match was the label, which can't take focus. Click
                // the EDITABLE element of that name instead.
                const found = await ctx.a11y.findElement({ name: target, processId: processId || activeWin?.processId }).catch(() => []);
                // (As a step of a batch only a field named exactly that: core/exact-names.ts.)
                const field = (found ?? []).filter((el: any) => EDITABLE_TYPE.test(String(el.controlType ?? '')) && !/^text$/i.test(String(el.controlType ?? ''))
                  && el.bounds?.width > 0 && el.bounds?.height > 0 && (!exactNamesOnly() || sameName(el.name, target)))[0];
                if (field) {
                  // Found, but below the fold of its window: scroll it in before clicking where it is not.
                  let at: { x: number; y: number; width: number; height: number } | undefined = field.bounds;
                  if (ctx.platform && activeWin) {
                    const vis = await ensureVisible(ctx.platform, { name: field.name || target, role: 'input', bounds: field.bounds }, activeWin, ctx.uiMaps);
                    if (vis.ok) at = vis.bounds; else { at = undefined; whyNot = vis.error; }
                  }
                  if (at) {
                    await ctx.desktop.mouseClick(at.x + Math.floor(at.width / 2), at.y + Math.floor(at.height / 2));
                    await new Promise(r => setTimeout(r, 100));
                    focused = true;
                  }
                }
              }
            }
          } catch (err) { if (isGuardRefusal(err)) throw err; /* else fall through */ }

          // Try CDP focus (browser), through the driver's evaluate: it is guarded, so a Stop pressed meanwhile refuses it.
          if (!focused) {
            try {
              if (await ctx.cdp.isConnected()) {
                const found = await ctx.cdp.evaluate(`((label, exact) => {
                  const lc = (s) => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                  for (const el of document.querySelectorAll('input, textarea, [contenteditable]')) {
                    const names = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('name')];
                    if (names.some(a => exact ? lc(a) === lc(label) : (a || '').toLowerCase().includes(label.toLowerCase()))) { el.focus(); return true; }
                  }
                  return false;
                })(${JSON.stringify(target)}, ${exactNamesOnly()})`);
                if (found) focused = true;
              }
            } catch (err) { if (isGuardRefusal(err)) throw err; /* else fall through */ }
          }

          // The lookup find_field uses (the compiled UI: a field's label may not be its accessibility name), scrolled into view.
          // Not as a step of a batch: this lookup ranks fields by how well their label fits, it has no exact match.
          if (!focused && ctx.platform && !exactNamesOnly()) {
            try {
              const at = await locateFieldByLabel(ctx.platform, ctx.uiMaps, target);
              if (at.ok) {
                await ctx.desktop.mouseClick(at.x, at.y);
                await new Promise(r => setTimeout(r, 100));
                focused = true;
              } else if (!/^no field named/.test(at.error)) {
                whyNot = at.error;   // found, but not reachable: say why. A plain miss keeps the earlier reason.
              }
            } catch { /* fall through */ }
          }

          if (!focused) {
            return { text: `Could not find element "${target}" to focus before typing${whyNot ? ` — ${whyNot}` : ''}`, isError: true };
          }

          // Mac bench 2026-11-17: "Answer", scrolled out of view at the end of a long page, took the focus by name, yet the
          // page kept it: the text went to the page, and the reply said it went into "Answer".
          let page: string | null = null;
          try { page = focusStayedOnPage(await ctx.a11y.getFocusedElement(), target, ctx.platform?.platform); } catch { /* unread: no evidence */ }
          if (page !== null) {
            return {
              text: `smart_type "${target}": nothing was typed — the focus stayed on the page${page ? ` ${quoteScreenText(page)}` : ''}, not in that field: ` +
                `the element exists but is not visible on screen, or did not take the focus. ` +
                `accessibility {"action":"set_value","name":${JSON.stringify(target)},"value":"<text>"} sets it without the focus.`,
              isError: true,
            };
          }
        }

        // Select-all only where it takes just the field's text: over a page it turned the page blue, and in TextEdit it wiped
        // the document (owner, 2026-11-15). A document or text area keeps its text unless the replace was asked for.
        let kept = '';
        if (replace) {
          let scope: ReturnType<typeof selectAllScope> = 'unknown';
          try { scope = selectAllScope(await ctx.a11y.getFocusedElement()); } catch { /* unread: as before, the field's select-all */ }
          if (scope === 'other' || (scope === 'document' && !asked)) {
            replace = false;
            kept = scope === 'other'
              ? ' (typed at the cursor: the focus is not in a text field, so nothing was selected)'
              : ' (typed at the cursor: this is a document or text area, so its text was kept; to add at the end, press mod+End first; mode:"replace" replaces all of it)';
          }
        }
        ctx.desktop.takeInputWarning?.();      // a warning left by some earlier keystrokes is not this call's
        // Short text: real keystrokes, the user's clipboard never touched. Longer text is pasted (below).
        const privateTyping = ctx.platform?.typingIsPrivate?.() !== false;
        // A clipboard of an image or a file cannot be put back after a paste: type the text instead, or refuse.
        const choice = typesAsKeys(text) && privateTyping ? 'keys'
          : pasteChoice(text, { nonTextClipboard: await ctx.platform?.clipboardHoldsNonText?.().catch(() => false) ?? false, privateTyping });
        if (choice === 'refuse') return { text: CLIPBOARD_HELD_REFUSAL, isError: true };
        const viaKeys = choice === 'keys';
        // Remember the user's clipboard: what we type — a password, say — must not stay on it afterwards (#243), and a
        // refused paste must not leave it there either.
        let prior: string | null = null;
        if (!viaKeys) { try { prior = await ctx.a11y.readClipboard(); } catch { /* unreadable: nothing to put back */ } }
        if (viaKeys) {
          if (replace) await ctx.desktop.keyPress('mod+a');
          await ctx.desktop.typeText(text);   // a refusal throws: nothing typed
        } else try {
          // Paste only what is really on the clipboard: a write that failed silently would paste the USER'S clipboard.
          const onClipboard = await writeClipboardVerified(t => ctx.a11y.writeClipboard(t), () => ctx.a11y.readClipboard(), text);
          await new Promise(r => setTimeout(r, 50));
          if (replace) await ctx.desktop.keyPress('mod+a');
          if (onClipboard) await ctx.desktop.keyPress('mod+v');
          // Typing it instead would show it to other processes here (it is why it was pasted): stop.
          else if (!privateTyping) throw new Error('the clipboard did not take the text, and typing it here would expose it to other processes');
          else await ctx.desktop.typeText(text);
        } catch (err) {
          // The keys were refused (a system dialog owns the keyboard): nothing was typed, so the text must not stay on the
          // user's clipboard.
          if (prior !== null) await unguarded(() => ctx.a11y.writeClipboard(prior!)).catch(() => {});
          throw err;
        }
        // Once the paste has landed, put the user's clipboard back, as type_text does (#243).
        if (prior !== null) {
          await waitForPaste(async () => (await ctx.a11y.getFocusedElement())?.value, text);
          await unguarded(() => ctx.a11y.writeClipboard(prior!)).catch(() => {});
        } else if (!viaKeys) {
          await new Promise(r => setTimeout(r, 100));
        }
        // Read the field back: does it show what was typed? A replaced field must hold it and nothing else.
        const rb = await readBackTyped(() => ctx.a11y.getFocusedElement(), text, { whole: replace });
        ctx.a11y.invalidateCache();

        const active = await ctx.a11y.getActiveWindow().catch(() => null);
        const activeInfo = active ? `[${active.processName}] "${active.title}"` : '(unknown)';
        // macOS: a modal dialog of another app may have had the keyboard — say where the text went.
        const warn = ctx.desktop.takeInputWarning?.();
        // The verdict sits inside the leading "(…)", before the target name and window title: content cannot pose as it.
        const how = `${viaKeys ? 'keys' : 'paste'}${!viaKeys && prior !== null ? ', clipboard restored' : ''}${rb.result === 'match' ? ', read back ✓' : ''}`;
        const fieldShows = rb.value !== undefined
          ? ` It shows: ${wrapUntrustedScreenContent(rb.value.length > 80 ? `${rb.value.slice(0, 79)}…` : rb.value)}` : '';
        // A field that can be read and is still empty may have got none of it (#377), or be a hidden input the app empties
        // (a terminal): a warning, not a failure. A replace that left other text in the field (not the text with a
        // suggestion after it) did not do what was asked.
        const empty = rb.result === 'mismatch' && rb.value === '';
        const failed = !empty && replace && rb.result === 'mismatch';
        const readBack = empty ? ` ⚠ ${EMPTY_AFTER_TYPING}`
          : failed
          ? ` ⚠ read back: the field shows different text, not the text asked for (its old text was not replaced, or the field rewrote it).${fieldShows}`
          : rb.result === 'suffix' || rb.result === 'mismatch'
            ? ` ⚠ read back: the field shows different text (an autocomplete suggestion, or the field reformatted it); check it before going on.${fieldShows}`
            : '';
        return {
          text: `Typed ${[...text].length} chars (${how})${target ? ` into "${target}"` : ''}${replace && !failed ? ' (replaced its content)' : ''}${kept} in ${activeInfo}${readBack}${warn ? ` ⚠ ${warn}` : ''}`,
          ...(failed ? { isError: true } : {}),
        };
      },
    },
  ];
}
