/**
 * `computer zoom` with a region outside the latest screenshot's image space came back as a 1x1 image and no error (#520):
 * a model that passed screen pixels for an image-space region took the blank for "nothing there". A region that misses the
 * image (or, with space:"screen", the screen) is now refused as invalid arguments; one that sticks out is clipped, and
 * the reply says so.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@nut-tree-fork/nut-js', () => ({
  mouse: { config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn() },
  keyboard: { config: {}, type: vi.fn() },
  screen: { grab: vi.fn() },
  Button: { LEFT: 0 },
  Key: new Proxy({}, { get: (_t, p) => p }),
  Point: class { constructor(public x: number, public y: number) {} },
  Region: class { constructor(public left: number, public top: number, public width: number, public height: number) {} },
}));
vi.mock('sharp', () => ({ default: vi.fn() }));

import { getDesktopTools } from '../tools/desktop';
import { setLastFrame } from '../platform/coord-scale';
import { classifyResult } from '../core/result-codes';

const region = getDesktopTools().find(t => t.name === 'desktop_screenshot_region')!;
afterEach(() => setLastFrame(null));

/** A 1920x1080 screen shown as a 640x360 image (3 px per image px). */
function machine() {
  const captureRegionForLLM = vi.fn(async (_x: number, _y: number, w: number, h: number) => ({ buffer: Buffer.from('x'), llmWidth: Math.max(1, Math.round(w / 3)), llmHeight: Math.max(1, Math.round(h / 3)) }));
  const ctx = {
    ensureInitialized: async () => {},
    getScreenshotScaleFactor: () => 3,
    getMouseScaleFactor: () => 3,
    desktop: { captureRegionForLLM, getScreenSize: () => ({ width: 1920, height: 1080 }) },
  } as never;
  return { ctx, captureRegionForLLM };
}

describe('zoom region bounds (#520)', () => {
  it('a region wholly outside the image is refused as invalid arguments, naming the image size and the screen-pixel space', async () => {
    const m = machine();
    const r = await region.handler({ x: 780, y: 370, width: 360, height: 120 }, m.ctx);
    expect(r.isError).toBe(true);
    expect(r.text).toContain('640x360');
    expect(r.text).toContain('space:"screen"');
    expect(m.captureRegionForLLM).not.toHaveBeenCalled();
    expect(classifyResult(r.text, true, false)?.code).toBe('INVALID_ARGS');
  });

  it('with space:"screen", a region off the screen is refused and names the screen size', async () => {
    const m = machine();
    const r = await region.handler({ x: 2000, y: 100, width: 100, height: 100, space: 'screen' }, m.ctx);
    expect(r.isError).toBe(true);
    expect(r.text).toContain('1920x1080');
    expect(m.captureRegionForLLM).not.toHaveBeenCalled();
  });

  it('a region partly outside is clipped to the image, and the reply says to what', async () => {
    const m = machine();
    const r = await region.handler({ x: 600, y: 300, width: 100, height: 100 }, m.ctx);
    expect(r.isError).toBeFalsy();
    expect(m.captureRegionForLLM).toHaveBeenCalledWith(1800, 900, 120, 180, expect.anything());
    expect(r.text).toContain('clipped to (600,300) 40x60');
    expect(r.text).toContain('(600,300) 40x60');
  });

  it('a region inside the image is captured as asked, with no clip note', async () => {
    const m = machine();
    const r = await region.handler({ x: 200, y: 100, width: 120, height: 60 }, m.ctx);
    expect(r.isError).toBeFalsy();
    expect(m.captureRegionForLLM).toHaveBeenCalledWith(600, 300, 360, 180, expect.anything());
    expect(r.text).not.toMatch(/clipped/i);
  });
});
