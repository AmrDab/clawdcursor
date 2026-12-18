/** drag_path's path is published as an array (like drag's); live macOS: an array path failed "must be a JSON array". */
import { describe, it, expect, vi } from 'vitest';
import { getExtraTools } from '../tools/extras';

describe('mouse_drag_stepped path', () => {
  function ctx() {
    const platform = { mouseMove: vi.fn(async () => {}), mouseDown: vi.fn(async () => {}), mouseUp: vi.fn(async () => {}) };
    return { platform, ctx: { ensureInitialized: async () => {}, platform, getMouseScaleFactor: () => 1 } as any };
  }
  const tool = () => getExtraTools().find(t => t.name === 'mouse_drag_stepped')!;

  it('an array of points draws', async () => {
    const { platform, ctx: c } = ctx();
    const r = await tool().handler({ path: [{ x: 1, y: 1 }, { x: 5, y: 5 }, { x: 9, y: 2 }], space: 'screen' }, c);
    expect(r.isError).toBeFalsy();
    expect(platform.mouseDown).toHaveBeenCalled();
    expect(platform.mouseUp).toHaveBeenCalled();
  });

  it('the old JSON-string form still works', async () => {
    const { ctx: c } = ctx();
    const r = await tool().handler({ path: '[{"x":1,"y":1},{"x":5,"y":5}]', space: 'screen' }, c);
    expect(r.isError).toBeFalsy();
  });

  it('points without numeric x/y are refused before anything moves', async () => {
    const { platform, ctx: c } = ctx();
    const r = await tool().handler({ path: [{ x: 1 }, { x: 'a', y: 2 }], space: 'screen' }, c);
    expect(r.isError).toBe(true);
    expect(platform.mouseDown).not.toHaveBeenCalled();
  });

  it('a platform with mouseMovePath gets the rest of the path in one call', async () => {
    const { platform, ctx: c } = ctx();
    const mouseMovePath = vi.fn(async () => {});
    (platform as any).mouseMovePath = mouseMovePath;
    const path = [{ x: 1, y: 1 }, { x: 5, y: 5 }, { x: 9, y: 2 }, { x: 12, y: 8 }, { x: 20, y: 9 }, { x: 30, y: 4 }];
    await tool().handler({ path, space: 'screen' }, c);
    expect(mouseMovePath).toHaveBeenCalledWith(path.slice(1));
    expect(platform.mouseMove).toHaveBeenCalledTimes(1);   // only the press point
  });

  it('a path of two or three points is still one call, cut into a line of moves through its points', async () => {
    const { platform, ctx: c } = ctx();
    const mouseMovePath = vi.fn(async (_p: Array<{ x: number; y: number }>) => {});
    (platform as any).mouseMovePath = mouseMovePath;
    await tool().handler({ path: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 200 }], space: 'screen' }, c);
    expect(mouseMovePath).toHaveBeenCalledTimes(1);
    const moves = mouseMovePath.mock.calls[0][0];
    expect(moves.length).toBeGreaterThanOrEqual(10);
    expect(moves).toContainEqual({ x: 300, y: 0 });
    expect(moves[moves.length - 1]).toEqual({ x: 300, y: 200 });
  });
});
