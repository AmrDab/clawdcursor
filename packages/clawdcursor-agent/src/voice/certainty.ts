/**
 * How sure realtime is that a task worked, from clawdcursor's own evidence on each result (the read-back and NOT verified
 * markers, the failed and refused result line, the tool and action), never from what the agent says. Every number is in
 * SCORE, to tune in one place.
 *
 * Looks (a screenshot, read_tree, copy_all_text...) are not acts. A look counts as checking the acts before it: they stop
 * lowering the score. An act after a look starts a new run of unchecked steps. Task certainty is the lowest unchecked step.
 */

export const SCORE = {
  failed: 0,         // an error, a refusal or a failure
  readBack: 95,      // by name, and clawdcursor read the value back
  windowFront: 90,   // open or focus, and clawdcursor says the window is there
  keysReadBack: 90,  // keys or typing, read back
  unverified: 70,    // by name with no read-back, keys or typing with no read-back, a scroll
  pixel: 40,         // by coordinates, or on an area with no names (a canvas)
} as const;

/** At or above this the agent may finish without a final screenshot. */
export const SURE = 80;

export interface StepScore { score: number; why: string }

/** A look: the agent saw the screen or its text. */
const LOOK = /^(?:read_tree|copy_all_text|screenshot|screenshot_region|zoom|ocr|ocr_read_screen|smart_read|desktop_screenshot|desktop_screenshot_region|page_context|read_text|get_tree|a11y_tree|read_ui_tree)$/;
/** Neither an act nor a look: reading small facts, waiting, moving the pointer. */
/** Reads by name: a look when they find something, nothing when they come back empty (find_element's own miss texts, tools/a11y.ts). */
const READ_BY_NAME = /^(?:find|find_element|get_value|a11y_get_value)$/;
const READ_MISS = /^\s*(?:\(no elements found\)|Not found in the readable part|accessibility search (?:TIMED OUT|FAILED))/;
const NEUTRAL = /^(?:wait|list|active|screen_size|list_displays|get_element|focused|state|list_children|wait_for|compile_ui|find_button|find_field|hover|move|mouse_move|mouse_hover|move_relative|clipboard_read|read_clipboard|system_time|report|shortcuts_list|list_tabs|get_windows|get_active_window|get_screen_size|get_system_time|pause_for_user|telemetry_optout)$/;
const PIXEL = /^(?:click|double_click|right_click|middle_click|triple_click|drag|drag_path|mouse_click|mouse_double_click|mouse_right_click|mouse_middle_click|mouse_triple_click|mouse_drag|mouse_drag_stepped|mouse_down|mouse_up)$/;
const KEYS = /^(?:key|key_press|key_down|key_up|type|type_text)$/;
const WINDOWS = /^(?:open_app|focus|focus_window|open_url|open_file|navigate|navigate_browser|maximize|maximize_window|minimize|minimize_window_to_taskbar|restore|restore_window|close|close_window|switch_tab|switch_tab_os)$/;

const FAILED = /\[(?:failed|refused)\b|^\s*(?:error|failed)\b/im;
const NOT_VERIFIED = /NOT verified|\[unverified\b/;
const READ_BACK = /read back ✓|\bVERIFIED:|— verified \d+ check|\[confirmed\b/;
/** open_app's success, as core words it (tools/orchestration.ts): the window it found is named. startedNoWindowText and notConfirmedText do not match. */
const OPENED_WITH_WINDOW = /(?:^|\n)Opened ".*" \(pid=\d+, window="/;
const WINDOW_OK = /window=|Focused matching window|in front|foreground|Maximized|Minimized|Close request posted|\bclosed\b/i;

export interface CallInfo { tool: string; args?: Record<string, unknown> }

/** The step's own name: the action of a compound tool, else the tool. */
function nameOf(c: CallInfo): string {
  const a = c.args?.action;
  return typeof a === 'string' && a ? a : c.tool;
}

/** 'look' for a look, 'neutral' for nothing to count, else the score of one act given the result evidence. */
export function scoreStep(c: CallInfo, text: string, isError: boolean): 'look' | 'neutral' | StepScore {
  const n = nameOf(c);
  if (LOOK.test(n)) return isError ? { score: SCORE.failed, why: 'failed' } : 'look';
  if (READ_BY_NAME.test(n) && !isError) return READ_MISS.test(text) ? 'neutral' : 'look';
  if (NEUTRAL.test(n) && !isError) return 'neutral';
  if (isError || FAILED.test(text)) return { score: SCORE.failed, why: 'failed' };
  // The browser tool's click is by visible text or selector, in the page's DOM: by name, not by pixel.
  if ((PIXEL.test(n) && c.tool !== 'browser') || /Opaque area/i.test(text)) return { score: SCORE.pixel, why: 'pixel drawing, not checked' };
  const verified = READ_BACK.test(text) && !NOT_VERIFIED.test(text);
  if (KEYS.test(n)) return verified ? { score: SCORE.keysReadBack, why: 'typed, read back' } : { score: SCORE.unverified, why: 'keys, not read back' };
  // The `[unverified]` result line core appends to every act with no read-back is not a doubt about the window: only core's own
  // "NOT verified" wording is. (It used to veto a confirmed open_app.)
  if (WINDOWS.test(n)) return (n === 'open_app' ? OPENED_WITH_WINDOW.test(text) : WINDOW_OK.test(text)) && !/NOT verified/.test(text) ? { score: SCORE.windowFront, why: 'window confirmed' } : { score: SCORE.unverified, why: 'window not confirmed' };
  if (n === 'scroll') return { score: SCORE.unverified, why: 'scrolled, not checked' };
  return verified ? { score: SCORE.readBack, why: 'read back' } : { score: SCORE.unverified, why: 'by name, not verified' };
}

/** The steps of a batch call, in order (a step that is not an object is skipped). */
function batchSteps(args: Record<string, unknown> | undefined): CallInfo[] {
  const steps = args?.steps;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap(s => {
    if (!s || typeof s !== 'object') return [];
    const o = s as { name?: unknown; tool?: unknown; arguments?: Record<string, unknown>; args?: Record<string, unknown> };
    const tool = typeof o.name === 'string' ? o.name : typeof o.tool === 'string' ? o.tool : '';
    return tool ? [{ tool, args: o.arguments ?? o.args }] : [];
  });
}

/** The unchecked steps of one task, fed one tool call at a time. */
export class Certainty {
  private unchecked: StepScore[] = [];
  private acted = false;

  /** A new request: nothing done yet. */
  reset(): void { this.unchecked = []; this.acted = false; }

  /** Take one result; returns the line to append to it. */
  record(c: CallInfo, text: string, isError: boolean): string {
    const calls = c.tool === 'batch' ? batchSteps(c.args) : [c];
    let line = '';
    for (const step of calls) {
      const r = scoreStep(step, text, isError && calls.length === 1);
      if (r === 'neutral') continue;
      if (r === 'look') { this.unchecked = []; line = 'certainty: checked (you looked at the screen)'; continue; }
      // A failed step is superseded by a later step that worked: the agent tried again another way.
      if (r.score > SCORE.failed) this.unchecked = this.unchecked.filter(u => u.score > SCORE.failed);
      this.unchecked.push(r); this.acted = true;
      line = `certainty: ${r.score}% (${r.why})`;
    }
    if (c.tool === 'batch' && isError) {
      const failed = { score: SCORE.failed, why: 'failed' };
      this.unchecked.push(failed); this.acted = true;
      line = `certainty: ${failed.score}% (${failed.why})`;
    }
    if (c.tool === 'batch' && calls.length > 1 && this.unchecked.length) {
      const low = Math.min(...this.unchecked.map(s => s.score));
      line = `certainty: ${low}% (lowest step since you last looked)`;
    }
    return line;
  }

  /**
   * What the Done line says. Measured ("certainty 95%") when every unchecked step is at least SURE; "checked on screen" when the
   * agent looked after its acts (we do not know what it judged, so no number); "certainty 40%, not checked" when it finished with
   * a step under SURE unchecked. '' when nothing was done.
   */
  describe(): string {
    if (!this.acted) return '';
    if (!this.unchecked.length) return 'checked on screen';
    const low = Math.min(...this.unchecked.map(s => s.score));
    return low >= SURE ? `certainty ${low}%` : `certainty ${low}%, not checked`;
  }

  /** The task's certainty: the lowest unchecked step; 100 when everything done was checked; null when nothing was done. */
  value(): number | null {
    if (!this.acted) return null;
    return this.unchecked.length ? Math.min(...this.unchecked.map(s => s.score)) : 100;
  }
}
