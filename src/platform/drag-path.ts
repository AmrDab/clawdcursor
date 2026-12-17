/**
 * The pointer points of a straight drag, and the pause between them. A drawing app joins the mouse events it gets with
 * straight segments, so a line loses nothing by being cut into few points; a drag-and-drop still needs several moves
 * past the press to cross its start threshold. The count follows the distance (one point per ~25 px) between 5 and 40,
 * so a line across a 4K screen is 40 points, not 75, and all of them go to the bridge in ONE call.
 */
export const DRAG_MIN_POINTS = 5;
export const DRAG_MAX_POINTS = 40;
export const DRAG_POINT_SLEEP_MS = 4;
const PX_PER_POINT = 25;

/** The points after the press point: the last one is exactly (ex, ey); coords are whole physical px. */
export function dragPoints(sx: number, sy: number, ex: number, ey: number): Array<{ x: number; y: number }> {
  const n = Math.min(DRAG_MAX_POINTS, Math.max(DRAG_MIN_POINTS, Math.ceil(Math.hypot(ex - sx, ey - sy) / PX_PER_POINT)));
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 1; i < n; i++) pts.push({ x: Math.round(sx + (ex - sx) * (i / n)), y: Math.round(sy + (ey - sy) * (i / n)) });
  pts.push({ x: Math.round(ex), y: Math.round(ey) });
  return pts;
}
