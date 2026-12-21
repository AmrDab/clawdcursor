/**
 * What a tool result means, in a form any calling agent can act on: an outcome (did the action take?), and for a
 * failure a stable code, a short hint and a safe next call.
 *
 *   confirmed  — the action ran and a check saw its effect (`expect` passed, `verify` passed)
 *   unverified — the action ran; nothing checked its effect
 *   refused    — it did not run: consent, the user's Stop or pause, a locked screen, a system dialog owning the keyboard
 *   failed     — it ran into an error, or ran without the expected effect (DEVIATION)
 *
 * Classified from the result text the tools already produce, so every tool gets it without changing any of them. Only
 * the head of a result is read for the error vocabulary: a long body (page text) can contain the same words as content.
 */

import { fenceActive } from './fence';
import { quoteScreenText } from './untrusted-screen-content';
import type { ResultCode } from './result-code-list';

export type { ResultCode };

export type ResultOutcome = 'confirmed' | 'unverified' | 'refused' | 'failed';


/** Tool names as the caller sees them: the compact MCP surface. */
export type Surface = 'mcp';

export interface ResultClass {
  outcome: ResultOutcome;
  code?: ResultCode;
  hint?: string;
  /** A safe next call, in the caller's own tool names. */
  next?: string;
}

interface Rule {
  code: ResultCode;
  /** The rule applies only while this holds (the fence's code means nothing with no fence). */
  when?: () => boolean;
  outcome: 'refused' | 'failed';
  test: RegExp;
  /** Look at the whole text, not just its head (DEVIATION is appended after the tool's own text). */
  whole?: boolean;
  hint: string;
  /** A hint that depends on the surface (tool names differ) wins over `hint`. */
  hintFor?: Partial<Record<Surface, string>>;
  /** A call, or a function of the original result text (a concrete name taken from it, never a <placeholder>). */
  next?: Partial<Record<Surface, string | ((text: string) => string | undefined)>>;
}

const PAUSE = (msg: string): Record<Surface, string> => ({
  mcp: `system {"action":"pause_for_user","message":"${msg}"}`,
});
const REREAD: Record<Surface, string> = { mcp: 'accessibility {"action":"compile_ui"}' };

/**
 * `template` with NAME replaced, as a JSON string, by the name to click: the closest name a find miss listed ("did you
 * mean"), else the one the caller gave in `a11y invoke "…" missed`; undefined without either. A listed name is screen text,
 * so it only ever goes into the call as a quoted JSON string.
 */
function smartClickFor(text: string, template: string): string | undefined {
  // The result line is trusted text, and a listed name is screen text: quoted like any other (quoteScreenText), never raw.
  const clean = (n: string | undefined) => (n === undefined ? undefined : quoteScreenText(n).slice(1, -1));
  const name = /Closest names:\n<untrusted-screen-content>\n\[[^\]\n]+\] "(.{1,60}?)"(?:\n|<|$)/.exec(text)?.[1]
    ?? /\binvoke "([^"\n]{1,60})" missed/i.exec(text)?.[1];
  const safe = clean(name);
  return safe ? template.replace('NAME', JSON.stringify(safe)) : undefined;
}

/**
 * The names a refused partial match lists (missText's inexact miss: nothing is named exactly as asked), null for any other
 * text. They are screen text, read from the untrusted block the miss wrote them into: a caller quotes them.
 */
export function partialMatchNames(text: string): string[] | null {
  if (!/no element is named exactly that: .{0,60}nothing was done/i.test(ownWords(text).slice(0, HEAD))) return null;
  const block = /<untrusted-screen-content>\n([\s\S]*?)<\/untrusted-screen-content>/.exec(text)?.[1] ?? '';
  const names = [...block.matchAll(/^\[[^\]\n]*\] ("(?:[^"\\\n]|\\.)*")/gm)].map(m => { try { return String(JSON.parse(m[1])); } catch { return ''; } });
  return [...new Set(names.filter(Boolean))];
}

/** The next call after a refused partial match: the same call, with one of the exact names it listed (at most three). */
function exactNameNext(text: string): string | undefined {
  const names = (partialMatchNames(text) ?? []).slice(0, 3).map(n => JSON.stringify(quoteScreenText(n).slice(1, -1)));
  return names.length ? `the same call again with the exact name ${names.join(' or ')}` : undefined;
}

/** First match wins: refusals before failures, specific before generic. */
const RULES: Rule[] = [
  // The test fence (core/fence.ts): the target is outside the processes this run is limited to.
  { code: 'FENCED', outcome: 'refused', test: /FENCED: /, when: fenceActive,
    hint: 'this run may only touch its own fixture windows; work in the window you were given' },
  { code: 'CONSENT_REQUIRED', outcome: 'refused', test: /needs one-time consent/i,
    hint: 'the user runs `clawdcursor consent --accept` once; no restart needed' },
  { code: 'KEYBOARD_OWNED', outcome: 'refused', test: /system dialog owns the keyboard/i,
    hint: 'a system dialog has the keyboard; answer or close it first', next: PAUSE('Close the system dialog that has the keyboard') },
  { code: 'SECURE_INPUT', outcome: 'refused', test: /secure input is on/i,
    hint: 'macOS sends keys and focus only to the app holding secure input (a password field); the user must leave that field',
    next: PAUSE('Leave the password field in <App>') },
  { code: 'SCREEN_LOCKED', outcome: 'refused', test: /screen is locked/i,
    hint: 'the screen is locked', next: PAUSE('Unlock the screen') },
  { code: 'CAPTURE_DENIED', outcome: 'refused', test: /screen recording permission denied/i,
    hint: 'the screen cannot be captured until the user grants Screen Recording; tools that do not capture still work',
    next: PAUSE('Grant Screen Recording to the app running clawdcursor (System Settings → Privacy & Security), then click Resume') },
  { code: 'VISION_DISABLED', outcome: 'refused', test: /vision is disabled on this server/i,
    hint: 'high-security mode: no screenshot goes to the model; read the screen without one', next: REREAD },
  { code: 'OWN_UI', outcome: 'refused', test: /is clawdcursor's own on-screen control/i,
    hint: 'that is the user\'s pill; target the app instead', next: REREAD },
  // A pause card (pause_for_user, confirm mode) is on screen: only the user's answer ends it, so the agent waits and does not act.
  { code: 'PAUSE_PENDING', outcome: 'refused', test: /a pause is waiting for the user on screen/i,
    hint: 'the user has not answered the pause card yet; wait for the answer, do not act' },
  // The pill's Pause (control.ts). A waiting reply, not a refusal: the same step again.
  { code: 'PAUSED', outcome: 'refused', test: /paused by the user — they have the desktop/i,
    hint: 'the user paused clawdcursor; call the same step again to keep waiting: it runs once they click Resume on the pill. Do not give up or act some other way' },
  // The user is using the computer (control.ts); they did not press Pause, so this is not PAUSED.
  { code: 'USER_ACTIVE', outcome: 'refused', test: /the user is using the computer/i,
    hint: "the user is using the computer, which they may while you work in the background; nothing was sent. Keep working by name meanwhile (pass the app's processId), and call this step again in a few seconds" },
  // Confirm mode (confirm-mode.ts): the user did not let a held act through. A held act still waiting is PAUSE_PENDING above.
  { code: 'NOT_CONFIRMED', outcome: 'refused', test: /not confirmed: confirm mode/i,
    hint: 'confirm mode held this act and the user did not let it through; nothing was sent, do not retry it' },
  // The host cancelled this call (control.ts CANCELLED_TEXT): it ends, and nothing else is stopped. No new code: the list is shared with the telemetry Worker.
  { code: 'STOPPED', outcome: 'refused', test: /cancelled: this call was stopped with its request/i,
    hint: 'the host cancelled this call, so it sent nothing more; nothing else is stopped' },
  { code: 'STOPPED', outcome: 'refused', test: /stopped by the user — they took control back/i,
    hint: 'the user stopped clawdcursor; nothing runs until their Resume gives control back',
    next: PAUSE('<what you want to do next>') },
  { code: 'FOREGROUND_CHANGED', outcome: 'refused', test: /an AI assistant — nothing was sent|the app this agent runs in \(.*\) — nothing was sent/i,
    hint: 'the window in front is an AI assistant, not your target; focus your target window first',
    next: { mcp: 'window {"action":"list"}' } },
  // smart_click: the point is in another app's window, such as a system dialog on top of the target (tools/click-owner.ts).
  { code: 'FOREGROUND_CHANGED', outcome: 'refused', test: /which is on top of .* — nothing was clicked/i,
    hint: 'a window of another app is on top of the target at that point, so nothing was clicked; bring the target to the front or close that window',
    next: { mcp: 'window {"action":"list"}' } },
  { code: 'FOREGROUND_CHANGED', outcome: 'refused', test: /foreground changed: /i,
    hint: 'the window in front is not the one you were working in; nothing was sent: focus your window, then send the SAME call again (no screenshot needed)',
    next: { mcp: 'window {"action":"focus","processName":"<your app>"}' } },
  { code: 'CLIPBOARD_HELD', outcome: 'refused', test: /^refused: the clipboard holds an image, file or other non-text data/,
    hint: 'the clipboard holds data that is not text and pasting would overwrite it; nothing was typed',
    next: PAUSE('Copy or clear the clipboard, or allow overwriting it, then click Resume') },
  { code: 'DANGEROUS_KEY', outcome: 'refused', test: /dangerous key combo/i,
    hint: 'it locks the screen or ends the session, so it is never sent; every other shortcut is allowed', next: PAUSE('Please <do this step> yourself') },
  // The browser tool's only match was in an iframe from another site (an ad, a widget): never acted in unless named (cdp-driver.ts).
  { code: 'CROSS_ORIGIN_FRAME', outcome: 'refused', test: /the only match is in a cross-origin iframe/i,
    hint: 'the only match is in an iframe from another site; act there only if it is the one you mean, with the frame the result names' },
  { code: 'DEVIATION', outcome: 'failed', test: /\nDEVIATION: /, whole: true,
    hint: 'it ran but the expected effect was not seen; read the screen before retrying, it may have taken', next: REREAD },
  { code: 'STALE_SCREENSHOT', outcome: 'refused',
    test: /an older screenshot|none has been taken|was not on screenshot s\d+ is in front/i,
    hint: 'the screen changed since the screenshot these coordinates came from; nothing was clicked',
    hintFor: {
      mcp: 'the screen changed since the screenshot these coordinates came from; nothing was clicked; if the target has a label, use accessibility smart_click instead of a new screenshot',
    },
    next: { mcp: 'computer {"action":"screenshot"}' } },
  { code: 'STALE_REF', outcome: 'failed', test: /ref rejected|unknown snapshot|snapshot .*(?:expired|stale)|call compile_ui first/i,
    hint: 'the screen changed since that snapshot; take a fresh one', next: REREAD },
  { code: 'READBACK_MISMATCH', outcome: 'failed', test: /but (?:the field shows|the focus is on) .* — Return not pressed/i,
    hint: 'the field does not show exactly what was typed, so it was not submitted; check it — press Return if it is right, fix it if not', next: REREAD },
  // A set / replace whose field holds something else: old text that was not cleared ("10030" for "30"), or a reformat.
  { code: 'READBACK_MISMATCH', outcome: 'failed', test: /the field shows .*, not the (?:value|text) asked for/i,
    hint: 'the field holds the text quoted in the result, not what was asked for: this call did not replace its old text, and the same call will not either; select the old text in the field (double-click or triple-click it), then type', next: REREAD },
  // A set that did nothing: the field can be read, and it is still empty.
  { code: 'READBACK_MISMATCH', outcome: 'failed', test: /the field still shows nothing, not the value asked for/i,
    hint: 'the field can be read and is still empty: the set did not reach it, and the same call will not either; click the field, then type', next: REREAD },
  // A select whose control shows another option afterwards.
  { code: 'READBACK_MISMATCH', outcome: 'failed', test: /Tried to select .* but it now shows /i,
    hint: 'the control shows another option than the one asked for: the pick did not take; read its options, then pick again', next: REREAD },
  { code: 'REPEATED', outcome: 'failed', test: /repeat guard/i,
    hint: 'the same call kept repeating without progress; change the approach' },
  // batch.ts: more steps than the cap; the refusal comes before step 1.
  { code: 'BATCH_TOO_LONG', outcome: 'failed', test: /is over the cap of \d+ steps per batch/i,
    hint: 'the batch was over the step cap and none of it ran; split it into batches within the cap' },
  // open_app was given a command line or a path (platform/app-aliases.ts): the call is wrong, and open_file is the one that runs it.
  { code: 'INVALID_ARGS', outcome: 'failed', test: /open_app takes an application name only/i,
    hint: 'open_app takes an app name only; nothing ran', next: { mcp: 'window {"action":"open_file","path":"<path>"}' } },
  { code: 'INVALID_ARGS', outcome: 'failed',
    test: /unknown action|missing required field|is required|must be (?:a )?finite|expect rejected|done_when rejected|NOT EXECUTED|invalid (?:arguments|args|json)/i,
    hint: 'fix the arguments; nothing ran' },
  { code: 'TIMEOUT', outcome: 'failed', test: /timed out|PSRunner timeout|ETIMEDOUT/i,
    hint: 'the app may be busy; read the screen again, then retry once', next: REREAD },
  // A browser read tries the agent's own browser first (attachOwn), so this means there is none to attach to yet. `connect`
  // attaches to it or launches it; no URL is needed (navigate attaches by itself too, but a caller with no URL gives up).
  { code: 'NOT_CONNECTED', outcome: 'failed', test: /not connected|no browser (?:is )?connected|ECONNREFUSED/i,
    hint: 'no browser session', next: { mcp: 'browser {"action":"connect"}' } },
  // The element WAS found; this verb does not apply to it ("TogglePattern not supported", "element cannot expand or collapse").
  // Before NOT_FOUND: an invoke miss is worded "missed — <reason>", and the reason decides which of the two it is.
  // Found, but the element is switched off: no verb and no click at its bounds will do anything.
  { code: 'UNSUPPORTED_ACTION', outcome: 'failed',
    test: /element is (?:not enabled|disabled)/i,
    hint: 'found it, but it is disabled; the app has to enable it first (a required field, a selection), read its state',
    next: { mcp: 'accessibility {"action":"state","name":"<name>"}' } },
  // Found, and the invoke itself threw: it may have acted before it threw, so do not repeat it or click the same spot.
  { code: 'UNSUPPORTED_ACTION', outcome: 'failed',
    test: /Invoke failed:/i,
    hint: 'found it, but the invoke threw; it may have taken effect, read the screen before trying again',
    next: REREAD },
  // First the activation cascade that tried EVERY verb (invoke, toggle, select, expand) and none took: suggesting those verbs
  // again would loop, so the next step is a click at the element's bounds.
  { code: 'UNSUPPORTED_ACTION', outcome: 'failed',
    test: /no (?:invoke|click)\/\w+(?:\/\w+)* pattern|does not support (?:AXPress|click\(\))|exposes no Action interface/i,
    hint: 'found it, but no activation (invoke / toggle / select / expand) takes on it; it is on screen, so click it at its bounds',
    next: { mcp: 'computer {"action":"click","x":<x>,"y":<y>,"space":"screen"} (bounds: accessibility find)' } },
  // One verb that does not fit this element ("TogglePattern not supported", "cannot expand or collapse").
  { code: 'UNSUPPORTED_ACTION', outcome: 'failed',
    test: /Pattern not supported|element (?:cannot|can't|does not|doesn't) (?:expand|collapse|be (?:toggled|selected|set))|element does not support (?:expand|collapse|toggle|select|AXScrollToVisible)|exposes (?:no|neither) (?:EditableText|Value)|no Selection interface/i,
    hint: 'found it, but it cannot be done that way (toggled / selected / set / expanded); try invoke / expand / toggle / select, or read its state',
    next: { mcp: 'accessibility {"action":"state","name":"<name>"}' } },
  // smart_type: the named field did not take the focus (out of view at the end of a page). Its text names the call that
  // works, a set by name (no focus, no scrolling): that is the next step, not a re-read (Mac, 2026-11-17). Taken only from
  // the very end of the reply, so a page title quoted earlier in it cannot pose as the call.
  { code: 'ELEMENT_HIDDEN', outcome: 'failed', test: /nothing was typed — the focus stayed on the page/i,
    hint: 'the field did not take the focus (out of view, or it refused it); set it by name: no focus or scrolling needed',
    next: { mcp: t => /(accessibility \{"action":"set_value","name":"(?:[^"\\\n]|\\.)*","value":"<text>"\}) sets it without the focus\.$/.exec(t)?.[1] ?? REREAD.mcp } },
  // Found, but not on screen / the action itself failed: not "the name may differ".
  { code: 'ELEMENT_HIDDEN', outcome: 'failed', test: /the element exists but is not visible on screen/i,
    hint: 'found, but not visible on screen — scroll it into view or open its container', next: REREAD },
  // Found more than once: which one is the caller's to say. The list is in the result.
  { code: 'AMBIGUOUS', outcome: 'failed', test: /elements on screen match that name, nothing was done|no element is named exactly that: .{0,60}nothing was done/i,
    hint: 'several elements have that name, or none has it exactly (a name that only starts with or contains it is never acted on); name the one you mean in full, or pass within (its window or dialog) or controlType',
    // By name, not by pixel (live 2026-11-17: a pixel next here sent the agent to screenshots for a whole CAD run). A refused
    // partial match names the exact candidates.
    next: { mcp: t => exactNameNext(t) ?? 'accessibility {"action":"invoke","name":"<its full name as listed>","controlType":"<its type as listed>"}' } },
  { code: 'ACTION_FAILED', outcome: 'failed', test: /missed — the action failed/i,
    hint: 'found, but the action failed', next: REREAD },
  // A window that is not there: list the windows, then focus one.
  { code: 'NOT_FOUND', outcome: 'failed',
    test: /no (?:open )?window (?:matching|named)|no (?:open )?window (?:or running app )?(?:matches|belongs to)|no window has a title containing|no window for that process|window not found|no window found for process|no matching window|failed to focus: no matching/i,
    hint: 'no such window; list the windows to see what is open',
    next: { mcp: 'window {"action":"list"}' } },
  // The invoke already pressed the visible label itself (project-mcp.ts pressVisibleLabel) and found none: smart_click was just tried.
  { code: 'NOT_FOUND', outcome: 'failed', whole: true,
    test: /\binvoke\b[^\n]{0,80}missed — element not found[\s\S]*Its visible label was not found on screen either\./i,
    hint: 'no element has that name and no visible label matches it; read the window to see what it calls things', next: REREAD },
  // An invoke that found no element of that name: the label may be drawn (canvas, image, custom UI) rather than exposed, and
  // smart_click finds text by OCR. The name is the one the caller gave; without it there is nothing concrete to put in the call.
  { code: 'NOT_FOUND', outcome: 'failed',
    test: /\binvoke\b[^\n]{0,80}missed — element not found/i,
    hint: 'no element has that name; the label may be drawn, not exposed',
    next: {
      mcp: t => smartClickFor(t, 'accessibility {"action":"smart_click","target":NAME}') ?? REREAD.mcp,
    } },
  // A find that matched nothing but listed close names: the first of them is the likely target.
  { code: 'NOT_FOUND', outcome: 'failed',
    test: /no element named "" among the \d+ named elements in this window\. closest names/i,
    hint: 'no element has that name; a close name is listed, the label may also be drawn, not exposed',
    next: {
      mcp: t => smartClickFor(t, 'accessibility {"action":"smart_click","target":NAME}') ?? REREAD.mcp,
    } },
  // Element / window vocabulary only: "helper not found", "model not found" are install problems, not a missing element.
  { code: 'NOT_FOUND', outcome: 'failed',
    test: /(?:element|window|field|button|option|item|tab|target) (?:was )?not found|not found: name=|missed —|no elements? (?:found|named)|no_clickable_target|no (?:editable )?field named|no option named|no (?:open )?window (?:matching|named)|no (?:open )?window (?:or running app )?(?:matches|belongs to)|no window has a title containing/i,
    hint: 'nothing matched; the name may differ or the element is off screen', next: REREAD },
  // accessibility focus on a name the platform could not focus (an app name on Linux: "grab_focus failed"). The platform's own
  // reason sits in an untrusted block, so only the opening is matched; the window tool focuses an app by name. Last, so a
  // reason that says "not found" is still NOT_FOUND.
  { code: 'ACTION_FAILED', outcome: 'failed', test: /^Could not focus ""/,
    hint: 'that name could not be focused as an element; to focus an app, use the window tool',
    next: { mcp: 'window {"action":"focus","processName":"<your app>"}' } },

  // Refusals the tools write themselves, grouped by what the caller does next (table: __tests__/result-code-refusals.test.ts).
  // A call the tool could not take: the arguments are wrong, nothing ran.
  { code: 'INVALID_ARGS', outcome: 'failed',
    test: /`(?:steps|path)` (?:must|needs)|path must be an array|every (?:point|step) needs|need at least 2 points|needs at least 2|a path is at most|must be (?:a )?(?:valid )?(?:JSON|non-empty|whole number|string|lowercase|a URI|an array)|must start with http|argument must be a URI|scheme must be|offset \S+ is past the end|provide (?:text|selector)|cannot be combined|already true, so the pause|name the field|nothing is paused/i,
    hint: 'fix the arguments as the text says; nothing ran' },
  // The platform layer is not up.
  { code: 'NOT_CONNECTED', outcome: 'failed', test: /platform adapter (?:not initialized|unavailable)|no platform adapter is available|accessibility bridge did not answer|could not read screen via any method/i,
    hint: 'the desktop layer is not ready; call the tool again in a moment, or check `clawdcursor doctor`' },
  // This platform or machine cannot do it: a different tool or route is the next call.
  { code: 'UNSUPPORTED_ACTION', outcome: 'failed', test: /not available on this platform|on this platform, so nothing was read|no on-screen prompt is available|delegate "" not registered/i,
    hint: 'not available here; use another route (desktop_screenshot + read_screen for OCR, or ask in your own chat when there is no prompt)', next: REREAD },
  // A thing the call named is not there.
  { code: 'NOT_FOUND', outcome: 'failed', test: /\(no focused element\)|parent \S* ?not found|No tab matching|No shortcut matched|no such file or folder|no registered Windows handler|Could not find element/i,
    hint: 'nothing matched what the call named; list what exists (windows, tabs, shortcuts) and name one of those', next: REREAD },
  { code: 'ELEMENT_HIDDEN', outcome: 'failed', test: /has zero bounds \(scrolled out of view\)/i,
    hint: 'the parent is scrolled out of view; scroll it into view, then list again', next: REREAD },
  // It ran into an error on the way: read the screen before repeating.
  { code: 'ACTION_FAILED', outcome: 'failed',
    test: /(?:Failed to launch|Navigation failed|Screenshot failed|Read failed|Select failed|Set failed|JS error|failed to launch handler|(?:open_url|open_uri|open_file|relaunch_with_cdp|cdp_\w+) failed|accessibility search FAILED|could not write|but the focus is not in a text field|threw:|^(?:submit_report|open_app|pause_for_user|resume_task|wait): )/i,
    hint: 'it ran into an error and may have done part of it; read the screen before repeating', next: REREAD },
];

/**
 * Calls that change something — the ones an outcome means anything for. An explicit list: reads, waits and calls that
 * return a value (build_uri, evaluate) must not get a line appended to what they return.
 */
const ACTING: Record<string, ReadonlySet<string>> = {
  computer: new Set(['click', 'double_click', 'right_click', 'middle_click', 'triple_click', 'drag', 'drag_path', 'scroll',
    'scroll_horizontal', 'mouse_down', 'mouse_up', 'type', 'key', 'key_press', 'key_down', 'key_up']),
  accessibility: new Set(['invoke', 'focus', 'set_value', 'expand', 'collapse', 'toggle', 'select',
    'smart_click', 'smart_type']),
  window: new Set(['focus', 'maximize', 'minimize', 'restore', 'close', 'resize', 'open_app', 'open_file', 'open_url',
    'switch_tab', 'navigate']),
  system: new Set(['clipboard_write', 'undo', 'shortcuts_run', 'open_uri', 'open_app', 'open_file', 'open_url', 'relaunch_with_cdp']),
  browser: new Set(['navigate', 'click', 'type', 'select_option', 'switch_tab', 'scroll']),
};

/** Is (compound tool, action) a call that changes something? */
export function isActingAction(compound: string, action: string | undefined): boolean {
  return !!action && !!ACTING[compound]?.has(action);
}

/**
 * Calls whose effect only a check can vouch for: `[unverified]` means something for these. Not for a scroll, hover, key
 * hold, focus, maximize or clipboard write: nothing there is left to confirm, and a line that always says "unverified" is
 * noise a model learns to skip.
 */
const UNVERIFIABLE: Record<string, ReadonlySet<string>> = {
  computer: new Set(['click', 'double_click', 'right_click', 'middle_click', 'triple_click', 'type', 'key', 'key_press', 'drag', 'drag_path']),
  accessibility: new Set(['invoke', 'set_value', 'toggle', 'select', 'smart_click', 'smart_type']),
  window: new Set(['close', 'open_app', 'open_file', 'open_url']),
  system: new Set(['open_uri', 'open_app', 'open_file', 'open_url', 'shortcuts_run', 'undo']),
  browser: new Set(['click', 'type', 'select_option']),
};
export function isUnverifiableAction(compound: string, action: string | undefined): boolean {
  return !!action && !!UNVERIFIABLE[compound]?.has(action);
}

const HEAD = 400;

function ownWords(text: string): string {
  return text
    .replace(/<untrusted-screen-content>[\s\S]*?<\/untrusted-screen-content>/g, ' ')
    .replace(/"[^"\n]*"/g, '""')
    .replace(/\b(\w+)='[^'\n]*'/g, "$1=''");
}

/**
 * Classify a result. `acting`: the call has an effect only a check can vouch for (a click, typing, a launch), so a success
 * nothing checked is `unverified`. `changes`: the call changes something without being worth an `unverified` line (a focus,
 * a maximize): it still gets `confirmed` when a check on it passed. A read gets no outcome.
 */
export function classifyResult(text: string, isError: boolean, acting: boolean, surface: Surface = 'mcp', changes = acting): ResultClass | null {
  if (isError) {
    const own = ownWords(text);
    const head = own.slice(0, HEAD);
    const r = RULES.find(rule => (!rule.when || rule.when()) && rule.test.test(rule.whole ? own : head));
    if (r) {
      const n = r.next?.[surface];
      return { outcome: r.outcome, code: r.code, hint: r.hintFor?.[surface] ?? r.hint, next: typeof n === 'function' ? n(text) : n };
    }
    return { outcome: 'failed', code: 'UNKNOWN', hint: 'read the screen, then try another way', next: REREAD[surface] };
  }
  // A success is never classified by its words: a page's text can say "not found" or "timed out" as content.
  if (!acting && !changes) return null;
  // The checks' own wording, at their own positions: a body that happens to contain "VERIFIED" on some line is not one.
  // Only where the checks write them, so nothing inside a result (typed text, a page, a window title) can pose as one:
  // `expect`'s verdict is appended at the very end; `verify` starts its reply; a typing read-back sits in the leading
  // "Typed N chars (…)" before any quoted text; a toggle / select / set writes `Toggled|Selected|Set (read back ✓)` before the
  // quoted element name, which is screen text.
  if (/ — verified \d+ check\(s\)$/.test(text) || /^VERIFIED:/.test(text) || /^Typed \d+ chars \((?:keys|paste)(?:, clipboard restored)?, read back ✓\)/.test(text)
    || /^(?:Toggled|Selected|Set) \(read back ✓\) "/.test(text)
    || /^Invoked \(read back ✓\) (?:\[[^\]]{1,40}\] )?"/.test(text)) {
    return { outcome: 'confirmed' };
  }
  // Nothing checked it. Only calls with an effect to check say so.
  if (!acting) return null;
  // No hint: not every tool takes `expect`, and the server instructions already say how to confirm.
  return { outcome: 'unverified' };
}

/** One line, appended to the result: `[failed · NOT_FOUND · hint: … · next: …]`. */
export function renderResultLine(c: ResultClass): string {
  const parts: string[] = [c.outcome];
  if (c.code) parts.push(c.code);
  if (c.hint) parts.push(`hint: ${c.hint}`);
  if (c.next) parts.push(`next: ${c.next}`);
  return `[${parts.join(' · ')}]`;
}

/** Results that are JSON keep their own status fields; appending text would break a caller that parses them. */
export function isJsonText(text: string): boolean {
  const t = text.trim();
  if (!t || !'{["0123456789-tfn'.includes(t[0])) return false;
  try { JSON.parse(t); return true; } catch { return false; }
}
