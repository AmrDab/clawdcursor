/** A drag is ONE bridge call (move-cursor-path), with a capped point count and exact end points; a failed call falls back to per-point moves. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@nut-tree-fork/nut-js', () => ({
  mouse: { config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn(async () => {}), pressButton: vi.fn(async () => {}), releaseButton: vi.fn(async () => {}) },
  keyboard: { config: {}, type: vi.fn() },
  screen: { grab: vi.fn() },
  Button: { LEFT: 0 },
  Key: new Proxy({}, { get: (_t, p) => p }),
  Point: class { constructor(public x: number, public y: number) {} },
  Region: class { constructor(public l: number, public t: number, public w: number, public h: number) {} },
}));
vi.mock('sharp', () => ({ default: vi.fn() }));

const runCalls: Array<Record<string, any>> = [];
let mode: 'ok' | 'throwPath' = 'ok';
vi.mock('../platform/ps-runner', () => ({
  psRunner: {
    run: (p: Record<string, any>) => {
      runCalls.push(p);
      if (mode === 'throwPath' && p.cmd === 'move-cursor-path') return Promise.reject(new Error('bridge down'));
      return Promise.resolve({ success: true });
    },
    start: vi.fn(), stop: vi.fn(),
  },
}));

import { WindowsAdapter } from '../platform/windows';
import { dragPoints, DRAG_MAX_POINTS, DRAG_MIN_POINTS } from '../platform/drag-path';

describe('dragPoints', () => {
  it('caps a long line at 40 points and ends exactly on the target', () => {
    const p = dragPoints(100, 200, 3700, 2300);
    expect(p).toHaveLength(DRAG_MAX_POINTS);
    expect(p[p.length - 1]).toEqual({ x: 3700, y: 2300 });
  });
  it('keeps at least 5 points on a short drag', () => {
    const p = dragPoints(10, 10, 14, 10);
    expect(p).toHaveLength(DRAG_MIN_POINTS);
    expect(p[p.length - 1]).toEqual({ x: 14, y: 10 });
  });
});

describe('WindowsAdapter.mouseDrag', () => {
  let a: WindowsAdapter;
  beforeEach(() => { runCalls.length = 0; mode = 'ok'; a = new WindowsAdapter(); });

  it('moves the whole line in one move-cursor-path call: first point is the start, last is exact', async () => {
    await a.mouseDrag(100, 200, 3700, 2300);
    const moves = runCalls.filter(c => c.cmd === 'move-cursor' || c.cmd === 'move-cursor-path');
    expect(moves.map(c => c.cmd)).toEqual(['move-cursor', 'move-cursor-path']);   // press point, then the line
    const path = moves[1];
    expect(path.points).toHaveLength(DRAG_MAX_POINTS);
    expect(path.points[path.points.length - 1]).toEqual([3700, 2300]);
    expect(path.sleepMs).toBe(4);
  });

  it('falls back to one move per point when the bridge call throws', async () => {
    mode = 'throwPath';
    await a.mouseDrag(0, 0, 100, 0);
    const single = runCalls.filter(c => c.cmd === 'move-cursor');
    expect(single).toHaveLength(1 + DRAG_MIN_POINTS);   // the press point + each path point
    expect(single[single.length - 1]).toMatchObject({ x: 100, y: 0 });
  });
});
