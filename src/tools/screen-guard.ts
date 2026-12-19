/**
 * Where screenshot binding (core/screen-binding.ts) meets the tools: which calls take a full screenshot, which are
 * image-space pointer actions, and the windows through the platform adapter. Used by the MCP wrapper and by batch
 * steps, so a batch of clicks read off one screenshot is checked step by step too.
 */
import { readFront } from '../platform/front-read';
import type { ToolContext } from './types';
import { checkImagePointer, recordShot, latestShotGuardsWindows, type ShotWindow } from '../core/screen-binding';
import { compactCall } from './compact-routes';

/** `computer` actions that point at coordinates; a granular tool is one when its route is (compactCall). */
const POINTER_ACTIONS = new Set(['click', 'double_click', 'right_click', 'middle_click', 'triple_click', 'hover', 'move', 'mouse_move',
  'scroll', 'scroll_horizontal', 'drag', 'drag_path']);

/** A platform read is bounded: a hung bridge must not hold up a click — on timeout the window check is skipped. */
const READ_MS = 1500;
function bounded<T>(p: Promise<T> | undefined): Promise<T | null> {
  if (!p) return Promise.resolve(null);
  return Promise.race([p.catch(() => null), new Promise<null>(r => { const t = setTimeout(() => r(null), READ_MS); t.unref?.(); })]);
}

/** An image-space pointer action with coordinates (not `space:"screen"`, not one at the cursor). */
export function isImagePointerCall(tool: string, action: string | undefined, args: Record<string, unknown>): boolean {
  const c = compactCall(tool, action);
  const pointer = c.tool === 'computer' && POINTER_ACTIONS.has(c.action ?? '');
  if (!pointer || args.space === 'screen') return false;
  // drag_path's `path` is a JSON string on the wire; mouse_drag also takes x1/y1/x2/y2; compact.ts turns computer-use's
  // `coordinate:[x,y]` into x/y after the guards, so it is checked here as x/y would be.
  return typeof args.x === 'number' || typeof args.startX === 'number' || typeof args.x1 === 'number'
    || typeof args.path === 'string' || Array.isArray(args.path) || Array.isArray(args.coordinate);
}

/** High-security mode (ctx.disableVision): why a call that returned an image is refused — a direct call or a batch step. */
export const VISION_DISABLED_REFUSAL = 'vision is disabled on this server (--no-vision / CLAWD_DISABLE_VISION), so no ' +
  'screenshot is sent to the model. Read the screen without one: the accessibility tree, or OCR text.';

/**
 * A full screenshot — the frame image coordinates refer to: `computer screenshot` (desktop_screenshot), or screenshot_full,
 * which no compound routes to. Zoom / region crops keep the frame they came from.
 */
export function isFullScreenshotCall(tool: string, action: string | undefined): boolean {
  const c = compactCall(tool, action);
  return (c.tool === 'computer' && c.action === 'screenshot') || tool === 'screenshot_full';
}

const toShot = (w: { processId?: number; title?: string; handle?: number | string }): ShotWindow =>
  ({ processId: w.processId, title: w.title, ...(w.handle !== undefined ? { handle: w.handle } : {}) });

export async function frontWindow(ctx: ToolContext): Promise<ShotWindow | null> {
  const w = await bounded(ctx.platform ? readFront(ctx.platform) : undefined);
  return w ? toShot(w as { processId?: number; title?: string; handle?: number | string }) : null;
}

/** Before an image-space pointer action: null to go ahead, or why not. */
export async function imagePointerRefusal(ctx: ToolContext, args: Record<string, unknown>): Promise<string | null> {
  return checkImagePointer(args.shot, await frontWindow(ctx));
}

type ShotRead = [Awaited<ReturnType<NonNullable<ToolContext['platform']>['listWindows']>> | null, ShotWindow | null];
const readShotWindows = (ctx: ToolContext): Promise<ShotRead> => Promise.all([bounded(ctx.platform?.listWindows()), frontWindow(ctx)]);

/**
 * The window reads noteScreenshot needs, started when the screenshot starts instead of after it: they are PowerShell-bridge
 * reads (~0.2 s of a ~0.45 s call) and the capture is node's own work, so the two overlap. Taken by the next noteScreenshot of
 * the same context; one that never comes (the call failed) leaves a read that goes stale and is dropped.
 */
let prefetched: { ctx: ToolContext; at: number; read: Promise<ShotRead> } | null = null;
const PREFETCH_FRESH_MS = 5_000;
export function prefetchShotWindows(ctx: ToolContext): void {
  prefetched = { ctx, at: Date.now(), read: readShotWindows(ctx) };
  prefetched.read.catch(() => undefined);
}

/** After a full screenshot: record it with the windows that exist now, and return the line naming it. */
export async function noteScreenshot(ctx: ToolContext): Promise<string> {
  // The window in front at capture is on the screenshot too: an untitled one (frameless app, picture-in-picture) is
  // never in a window list, and without it every click on it would be refused, screenshot after screenshot.
  const early = prefetched && prefetched.ctx === ctx && Date.now() - prefetched.at < PREFETCH_FRESH_MS ? prefetched.read : null;
  prefetched = null;
  const [list, front] = await (early ?? readShotWindows(ctx));
  const windows = (list ?? []).map(w => toShot(w as { processId?: number; title?: string; handle?: number | string }));
  if (front && windows.length > 0) windows.push(front);
  const id = recordShot(windows);
  const guard = latestShotGuardsWindows()
    ? 'an image-space click is refused if a window it did not show comes to the front'
    : 'the window list was unavailable, so image-space clicks from it are checked by screenshot id only';
  return `Screenshot id: ${id} — ${guard}; computer clicks may pass shot:"${id}".`;
}
