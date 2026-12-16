/**
 * The ONE window the agent is working in, by its handle (Windows): set when open_app or window focus brings a window up.
 *
 * The input guard (control.ts) used to know the agent's window only by its process, so a second window of the same app
 * (Paint opens every "Untitled - Paint" in one process) passed as "the same window": strokes went into a sibling the user
 * or an earlier run had left open. An input whose window in front is a SIBLING of the target (same app, another handle)
 * puts the target back in front, or is refused when it is gone. This module only holds the state, so the platform adapter
 * (which picks a window by title) and the guard read the same answer without importing each other.
 */

export interface TargetWindow {
  handle: number;
  processId: number;
  processName: string;
  /** A Store app's frame hosts another app: the app's own process, so two Store apps' frames are not siblings. */
  hostedProcessId?: number;
  title?: string;
  /** The window class when known: another window of the same app with the same class is a sibling, a dialog or popup is not. */
  className?: string;
}

let target: TargetWindow | undefined;
/** Handles of windows the agent opened or brought up, oldest first (the most recent few): "most recently opened" for a focus by title. */
const opened: number[] = [];
const OPENED_MAX = 16;

export const getTarget = (): TargetWindow | undefined => target;
export function setTarget(t: TargetWindow): void {
  target = t;
  noteOpened(t.handle);
}
export function clearTarget(): void { target = undefined; }
export function noteOpened(handle: number): void {
  const at = opened.indexOf(handle);
  if (at >= 0) opened.splice(at, 1);
  opened.push(handle);
  if (opened.length > OPENED_MAX) opened.shift();
}
/** Opened handles, oldest first. */
export const recentlyOpened = (): readonly number[] => opened;
export function resetTarget(): void { target = undefined; opened.length = 0; }
