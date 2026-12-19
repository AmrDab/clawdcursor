/**
 * A drag on Windows, as the app receives it: the pointer rests on the press point, the button goes down and is held, the
 * pointer moves through several points, and the button is released. Every move is a real mouse event (the bridge's MoveTo,
 * SendInput), never a bare cursor warp: a warp queues nothing, so a canvas that reads pointer input could see the release
 * before any move and draw nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const log = vi.hoisted(() => ({ events: [] as Array<{ what: string; at: number; points?: number[][] }> }));
vi.mock('@nut-tree-fork/nut-js', () => ({
  mouse: {
    config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn(async () => {}),
    pressButton: vi.fn(async () => { log.events.push({ what: 'down', at: Date.now() }); }),
    releaseButton: vi.fn(async () => { log.events.push({ what: 'up', at: Date.now() }); }),
  },
  keyboard: { config: {}, type: vi.fn() },
  screen: { grab: vi.fn() },
  Button: { LEFT: 0, RIGHT: 1, MIDDLE: 2 },
  Key: new Proxy({}, { get: (_t, p) => p }),
  Point: class { constructor(public x: number, public y: number) {} },
  Region: class { constructor(public l: number, public t: number, public w: number, public h: number) {} },
}));
vi.mock('sharp', () => ({ default: vi.fn() }));
vi.mock('../platform/ps-runner', () => ({
  psRunner: {
    run: async (p: Record<string, any>) => {
      if (p.cmd === 'move-cursor') log.events.push({ what: 'move', at: Date.now(), points: [[p.x, p.y]] });
      if (p.cmd === 'move-cursor-path') log.events.push({ what: 'path', at: Date.now(), points: p.points });
      return { success: true };
    },
    start: vi.fn(), stop: vi.fn(),
  },
}));

import { WindowsAdapter } from '../platform/windows';
import { dragPoints, pathMoves, DRAG_HOVER_MS, DRAG_HOLD_MS, DRAG_FIRST_MOVE_PX, DRAG_MIN_POINTS } from '../platform/drag-path';
import { buildUnifiedTools } from '../tools/projected/tools';
import type { AgentToolContext } from '../tools/projected/types';
import { getCompactTools } from '../tools/compact';

let a: WindowsAdapter;
beforeEach(() => { log.events.length = 0; vi.useFakeTimers(); vi.setSystemTime(1_000_000); a = new WindowsAdapter(); });
afterEach(() => vi.useRealTimers());

/** Run a call to its end with the fake clock advancing 1 ms at a time. */
async function run<T>(p: Promise<T>): Promise<T> {
  let done = false;
  const q = p.finally(() => { done = true; });
  q.catch(() => {});   // the caller awaits q; this only keeps a rejection from being reported before it does
  for (let i = 0; i < 2000 && !done; i++) await vi.advanceTimersByTimeAsync(1);
  return q;
}
const whats = () => log.events.map(e => e.what);
const at = (what: string) => log.events.find(e => e.what === what)!;

describe('WindowsAdapter.mouseDrag', () => {
  it('hovers the start, presses, holds, moves through the line, releases, in that order and with those pauses', async () => {
    await run(a.mouseDrag(1620, 900, 2220, 1500));
    expect(whats()).toEqual(['move', 'down', 'path', 'up']);
    expect(at('move').points).toEqual([[1620, 900]]);
    expect(at('down').at - at('move').at).toBeGreaterThanOrEqual(DRAG_HOVER_MS);
    expect(at('path').at - at('down').at).toBeGreaterThanOrEqual(DRAG_HOLD_MS);
    const pts = at('path').points!;
    expect(pts.length).toBeGreaterThanOrEqual(3);            // at least 2 moves between the press and the end point
    expect(Math.hypot(pts[0][0] - 1620, pts[0][1] - 900)).toBeGreaterThanOrEqual(DRAG_FIRST_MOVE_PX);
    expect(pts[pts.length - 1]).toEqual([2220, 1500]);
    expect(at('up').at).toBeGreaterThanOrEqual(at('path').at);
  });

  it('costs no more than the hover and the hold on top of the moves', async () => {
    await run(a.mouseDrag(0, 0, 100, 0));
    expect(at('up').at - at('move').at).toBeLessThanOrEqual(DRAG_HOVER_MS + DRAG_HOLD_MS + 5);   // the bridge call is instant here
  });

  it('releases the button when the moves throw', async () => {
    vi.spyOn(a, 'mouseMovePath').mockRejectedValueOnce(new Error('boom'));
    await expect(run(a.mouseDrag(0, 0, 100, 0))).rejects.toThrow('boom');
    expect(whats()).toEqual(['move', 'down', 'up']);
  });
});

describe('a short drag still moves past the drag threshold first', () => {
  it('a 30 px line: first move 12 px out, 5 points, exact end', () => {
    const p = dragPoints(100, 100, 130, 100);
    expect(p).toHaveLength(DRAG_MIN_POINTS);
    expect(p[0]).toEqual({ x: 112, y: 100 });
    expect(p[p.length - 1]).toEqual({ x: 130, y: 100 });
  });
  it('a long line keeps its even spacing', () => {
    const p = dragPoints(0, 0, 1000, 0);
    expect(p).toHaveLength(40);
    expect(p[0]).toEqual({ x: 25, y: 0 });
    expect(p[1].x - p[0].x).toBe(25);
  });
});

describe('pathMoves', () => {
  it('a two-point path becomes a line of moves, not one jump', () => {
    const m = pathMoves([{ x: 0, y: 0 }, { x: 600, y: 0 }]);
    expect(m.length).toBeGreaterThanOrEqual(DRAG_MIN_POINTS);
    expect(m[m.length - 1]).toEqual({ x: 600, y: 0 });
  });
  it('a three-point path keeps its corner', () => {
    const m = pathMoves([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]);
    expect(m).toContainEqual({ x: 100, y: 0 });
    expect(m[m.length - 1]).toEqual({ x: 100, y: 100 });
  });
  it('a path with 5 or more moves is sent as given', () => {
    const path = Array.from({ length: 7 }, (_, i) => ({ x: i * 40, y: i * 3 }));
    expect(pathMoves(path)).toEqual(path.slice(1));
  });
});

const dragCtx = () => ({
  platform: a,
  screen: { logicalWidth: 3840, logicalHeight: 2400, physicalWidth: 3840, physicalHeight: 2400, dpiRatio: 1 },
}) as unknown as AgentToolContext;
const tool = (name: string) => buildUnifiedTools().find(t => t.name === name)!;

describe('drag with a path (drag_path)', () => {
  it('two points: hover, settle, press, hold, at least 5 moves, release', async () => {
    vi.spyOn(a, 'getActiveWindow').mockResolvedValue(null as never);
    const r = await run(tool('drag').execute({ path: [{ x: 1620, y: 900 }, { x: 2220, y: 1500 }], space: 'screen' }, dragCtx()));
    expect(r.success).toBe(true);
    expect(whats()).toEqual(['move', 'down', 'path', 'up']);
    expect(at('down').at - at('move').at).toBeGreaterThanOrEqual(DRAG_HOVER_MS);
    expect(at('path').at - at('down').at).toBeGreaterThanOrEqual(DRAG_HOLD_MS);
    expect(at('path').points!.length).toBeGreaterThanOrEqual(DRAG_MIN_POINTS);
    expect(at('path').points!.at(-1)).toEqual([2220, 1500]);
  });
});

describe('mouse_down / mouse_up', () => {
  it('a press right after a move waits out the hover; one long after a move does not', async () => {
    await run(a.mouseMove(10, 10));
    await run(a.mouseDown('left'));
    expect(at('down').at - at('move').at).toBeGreaterThanOrEqual(DRAG_HOVER_MS);
    await run(a.mouseUp('left'));
    log.events.length = 0;
    await vi.advanceTimersByTimeAsync(500);
    const t0 = Date.now();
    await run(a.mouseDown('left'));
    expect(at('down').at - t0).toBeLessThanOrEqual(1);
  });

  it('mouse_down returns only after the hold, so the next move is not part of the press', async () => {
    await vi.advanceTimersByTimeAsync(500);   // no recent move: no hover wait
    await run(a.mouseDown('left'));
    expect(Date.now() - at('down').at).toBeGreaterThanOrEqual(DRAG_HOLD_MS);
  });

  it('take x, y and space as click does: the pointer goes there first', async () => {
    const d = await run(tool('mouse_down').execute({ x: 1620, y: 900, space: 'screen' }, dragCtx()));
    expect(d).toMatchObject({ success: true, text: 'Mouse left down at screen (1620,900).' });
    const u = await run(tool('mouse_up').execute({ x: 540, y: 300 }, dragCtx()));   // image space: ×3 on a 3840-wide screen
    expect(u.text).toBe('Mouse left up at image (540,300) → screen (1620,900).');
    expect(whats()).toEqual(['move', 'down', 'move', 'up']);
    expect(log.events[2].points).toEqual([[1620, 900]]);
  });

  it('without a point they press and release where the pointer is', async () => {
    expect((await run(tool('mouse_down').execute({}, dragCtx()))).text).toBe('Mouse left down.');
    expect((await run(tool('mouse_up').execute({ space: 'screen' }, dragCtx()))).text).toBe('Mouse left up.');
    expect(whats()).toEqual(['down', 'up']);
  });

  it('a bad point refuses the press, and still releases', async () => {
    const d = await run(tool('mouse_down').execute({ x: 5 }, dragCtx()));
    expect(d.success).toBe(false);
    const u = await run(tool('mouse_up').execute({ x: 5 }, dragCtx()));
    expect(u.success).toBe(false);
    expect(whats()).toEqual(['up']);
  });

  it('the compact tool passes space through without the "ignored an argument" note', () => {
    const computer = getCompactTools().find(t => t.name === 'computer')!;
    expect(Object.keys(computer.parameters)).toEqual(expect.arrayContaining(['x', 'y', 'space']));
    for (const name of ['mouse_down', 'mouse_up']) {
      expect(Object.keys(tool(name).inputSchema.properties as object)).toEqual(expect.arrayContaining(['x', 'y', 'space', 'button']));
    }
  });
});

describe('the bridge sends pointer moves as real mouse events', () => {
  const ps = readFileSync(join(__dirname, '..', '..', 'scripts', 'ps-bridge.ps1'), 'utf8');
  const body = (fn: string) => ps.slice(ps.indexOf(`function ${fn} {`), ps.indexOf('\nfunction ', ps.indexOf(`function ${fn} {`) + 1));
  it('move-cursor and move-cursor-path go through MoveTo, not a bare SetCursorPos', () => {
    for (const fn of ['Cmd-MoveCursor', 'Cmd-MoveCursorPath']) {
      expect(body(fn)).toContain('[ScreenPM]::MoveTo(');
      expect(body(fn)).not.toContain('SetCursorPos');
    }
  });
  it('MoveTo is an absolute SendInput move across the virtual desktop', () => {
    const moveTo = ps.slice(ps.indexOf('public static void MoveTo('), ps.indexOf('public static void MoveTo(') + 900);
    expect(moveTo).toContain('SendInput(1, i,');
    expect(moveTo).toContain('0x0001 | 0x4000 | 0x8000');
  });
});
