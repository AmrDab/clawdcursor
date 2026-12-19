/**
 * A refusal a tool writes itself never comes back as UNKNOWN: each has a code, and a hint that says what to do. The texts
 * are the ones src/tools writes (a name or number filled in where the tool does), one row per refusal path.
 */
import { describe, it, expect } from 'vitest';
import { classifyResult } from '../core/result-codes';

const ROWS: Array<[string, string]> = [
  ['INVALID_ARGS', 'batch: `steps` must be a valid JSON array.'],
  ['INVALID_ARGS', 'batch: `steps` must be a JSON array of { name, arguments, expect? }.'],
  ['INVALID_ARGS', 'batch: `steps` must be a non-empty array of { name, arguments, expect? }.'],
  ['INVALID_ARGS', 'batch: every step needs a string `name` (the tool to call).'],
  ['BATCH_TOO_LONG', 'batch: 41 steps is over the cap of 40 steps per batch, so none ran. Split it into batches of at most 40 steps.'],
  ['INVALID_ARGS', 'mouse_drag_stepped: path must be an array of {x,y} points'],
  ['INVALID_ARGS', 'mouse_drag_stepped: every point needs numeric x and y'],
  ['INVALID_ARGS', 'mouse_drag_stepped: need at least 2 points'],
  ['INVALID_ARGS', 'drag: `path` must be an array of {x,y} points'],
  ['INVALID_ARGS', 'drag: `path` needs at least 2 {x,y} points with finite coords'],
  ['INVALID_ARGS', 'click: `path` must be a non-empty array of {x,y} points with finite coords'],
  ['INVALID_ARGS', 'click: a path is at most 100 points and 30 s (points × interval_ms); got 120 points × 100 ms. Split it into several calls.'],
  ['INVALID_ARGS', 'key: "combo" must be a string, e.g. "Return" or "mod+s" — got 5.'],
  ['INVALID_ARGS', 'key: "repeat" must be a whole number from 1 to 100.'],
  ['INVALID_ARGS', 'cdp_connect: port must be a whole number from 1 to 65535.'],
  ['INVALID_ARGS', 'cdp_click: provide text or selector.'],
  ['INVALID_ARGS', 'cdp_type: provide selector or label.'],
  ['INVALID_ARGS', 'open_url: url must start with http:// or https://'],
  ['INVALID_ARGS', 'open_uri: argument must be a URI with a scheme (e.g. mailto:, tel:, https:, slack:)'],
  ['INVALID_ARGS', 'build_uri: scheme must be lowercase letters/digits/+/./- starting with a letter'],
  ['INVALID_ARGS', 'build_uri: query must be valid JSON object'],
  ['INVALID_ARGS', 'offset 90 is past the end: 12 elements match.'],
  ['INVALID_ARGS', 'pause_for_user: done_when cannot be combined with `choices` / `input`: a question is answered only by the user\'s click or text.'],
  ['INVALID_ARGS', 'pause_for_user: done_when is already true, so the pause would end at once. Pick conditions that only become true after the user\'s step.'],
  ['INVALID_ARGS', 'resume_task: nothing is paused.'],
  ['INVALID_ARGS', 'Set failed: name the field (its accessibility name), or pass element_id + snapshot_id from compile_ui. To type into the focused field, use type.'],
  ['NOT_CONNECTED', 'copy_all_text: platform adapter unavailable.'],
  ['NOT_CONNECTED', 'minimize_window: no platform adapter is available.'],
  ['NOT_CONNECTED', 'open_file: platform adapter not initialized'],
  ['NOT_CONNECTED', 'accessibility search FAILED (the accessibility bridge did not answer — this is not "nothing found").'],
  ['NOT_CONNECTED', '(could not read screen via any method)'],
  ['UNSUPPORTED_ACTION', 'OCR is not available on this platform. Use desktop_screenshot + read_screen instead.'],
  ['UNSUPPORTED_ACTION', 'ocr cannot read one window by itself on this platform, so nothing was read. To read it: use scope screen.'],
  ['UNSUPPORTED_ACTION', 'pause_for_user: no on-screen prompt is available on this machine (the overlay is off).'],
  ['UNSUPPORTED_ACTION', 'computer: delegate "mouse_x" not registered'],
  ['NOT_FOUND', '(no focused element)'],
  ['NOT_FOUND', 'a11y_list_children: parent @12,40 not found.'],
  ['NOT_FOUND', 'No tab matching "Docs" found.'],
  ['NOT_FOUND', 'No shortcut matched intent "frobnicate". Try one of these: save, copy.'],
  ['NOT_FOUND', 'open_file failed: no such file or folder: C:\\nope.txt'],
  ['NOT_FOUND', 'open_uri: no registered Windows handler found for "foo:". URI was not dispatched.'],
  ['NOT_FOUND', 'Could not find element "Save" to focus before typing'],
  ['ELEMENT_HIDDEN', 'a11y_list_children: parent X has zero bounds (scrolled out of view) and no children in the accessibility tree.'],
  ['ACTION_FAILED', 'Failed to launch "Notepad": spawn error'],
  ['ACTION_FAILED', 'Navigation failed: net::ERR_NAME_NOT_RESOLVED'],
  ['ACTION_FAILED', 'Screenshot failed: no display'],
  ['ACTION_FAILED', 'open_url failed: no browser'],
  ['ACTION_FAILED', 'relaunch_with_cdp failed: app did not restart'],
  ['ACTION_FAILED', 'cdp_page_context failed: target closed'],
  ['ACTION_FAILED', 'telemetry_optout: could not write C:\\x; the user can run `clawdcursor optout` or set CLAWD_TELEMETRY=0.'],
  ['ACTION_FAILED', 'set_field_value: clicked "Name", but the focus is not in a text field, so nothing was typed. Find the field (find_field) and set it by its element_id.'],
  ['ACTION_FAILED', 'threw: boom'],
];

describe('every refusal a tool writes has a code, never UNKNOWN', () => {
  it.each(ROWS)('%s <- %s', (code, text) => {
    const c = classifyResult(text, true, true)!;
    expect(c.code).toBe(code);
    expect(c.code).not.toBe('UNKNOWN');
    expect(c.hint?.length ?? 0).toBeGreaterThan(10);
  });
});
