/**
 * Who is in front, for a check that only needs identity (process, handle, caption, app, shell/owned flags): before and
 * after a click or drag, the input guard, the screenshot binding. On Windows this is a Win32-only bridge read (a few ms);
 * getActiveWindow asks UIA for the name, bounds and window pattern, which wait on a busy app's UI thread (62 ms each while
 * Paint draws). A caller that uses bounds or minimized state keeps calling getActiveWindow. Falls back to it when the
 * identity read is missing or answers nothing, so a check never silently turns into "cannot tell".
 */
import type { WindowInfo } from './types';

interface Front { getActiveWindow(): Promise<WindowInfo | null>; getForegroundIdentity?(): Promise<WindowInfo | null> }

export async function readFront(p: Front): Promise<WindowInfo | null> {
  if (p.getForegroundIdentity) {
    const w = await p.getForegroundIdentity().catch(() => null);
    if (w) return w;
  }
  return p.getActiveWindow();
}
