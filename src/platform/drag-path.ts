/**
 * The pointer points of a straight drag, and the pause between them. A drawing app joins the mouse events it gets with
 * straight segments, so a line loses nothing by being cut into few points; a drag-and-drop still needs several moves
 * past the press to cross its start threshold. The count follows the distance (one point per ~25 px) between 5 and 40,
 * so a line across a 4K screen is 40 points, not 75, and all of them go to the bridge in ONE call.
 */
import { sleep } from '../sleep';

export const DRAG_MIN_POINTS = 5;
export const DRAG_MAX_POINTS = 40;
export const DRAG_POINT_SLEEP_MS = 4;
const PX_PER_POINT = 25;

/** The pointer rests on the press point this long before the button goes down: the app sees it arrive (hover, enter) first. */
export const DRAG_HOVER_MS = 50;
/** The button is held this long before the first move, so the press is not read as part of the move. */
export const DRAG_HOLD_MS = 80;
/** The first move after the press is at least this far (physical px), past any drag-start threshold, when the line is that long. */
export const DRAG_FIRST_MOVE_PX = 12;

/**
 * The points after the press point: the first is DRAG_FIRST_MOVE_PX along the line (or the end, on a shorter one), the
 * rest are evenly spaced, and the last is exactly (ex, ey); coords are whole physical px.
 */
export function dragPoints(sx: number, sy: number, ex: number, ey: number): Array<{ x: number; y: number }> {
  const d = Math.hypot(ex - sx, ey - sy);
  const n = Math.min(DRAG_MAX_POINTS, Math.max(DRAG_MIN_POINTS, Math.ceil(d / PX_PER_POINT)));
  const t0 = d > 0 ? Math.min(1, Math.max(DRAG_FIRST_MOVE_PX / d, 1 / n)) : 1;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n - 1; i++) {
    const t = t0 + (1 - t0) * (i / (n - 1));
    pts.push({ x: Math.round(sx + (ex - sx) * t), y: Math.round(sy + (ey - sy) * t) });
  }
  pts.push({ x: Math.round(ex), y: Math.round(ey) });
  return pts;
}

/**
 * The moves of a drag through a path, after its first point (the press). A path that already has DRAG_MIN_POINTS moves is
 * sent as given; a shorter one (two or three points: one jump per segment) gets each segment cut into dragPoints, so the
 * app sees a drag, not a jump.
 */
export function pathMoves(path: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  if (path.length - 1 >= DRAG_MIN_POINTS) return path.slice(1);
  return path.slice(1).flatMap((p, i) => dragPoints(path[i].x, path[i].y, p.x, p.y));
}

let movedAt = 0;
/** A pointer move was just sent (both Windows input layers call it). */
export function pointerMoved(): void { movedAt = Date.now(); }
/** Before a press: wait out what is left of DRAG_HOVER_MS since the last pointer move. Nothing to wait after an older move. */
export async function hoverSettled(): Promise<void> {
  const left = DRAG_HOVER_MS - (Date.now() - movedAt);
  if (left > 0) await sleep(Math.min(left, DRAG_HOVER_MS));
}
