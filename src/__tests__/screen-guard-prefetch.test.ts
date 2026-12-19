/**
 * noteScreenshot's window reads can start with the screenshot (prefetchShotWindows) so they overlap the capture: they are
 * taken once, by the next noteScreenshot of the same context, and a note without a prefetch reads for itself.
 */
import { describe, it, expect, vi } from 'vitest';
import { prefetchShotWindows, noteScreenshot } from '../tools/screen-guard';
import type { ToolContext } from '../tools/types';

const ctxWith = () => {
  const listWindows = vi.fn(async () => [{ processId: 1, title: 'A', handle: 11 }]);
  const getActiveWindow = vi.fn(async () => ({ processId: 1, title: 'A', handle: 11 }));
  const ctx = { platform: { listWindows, getActiveWindow } } as unknown as ToolContext;
  return { ctx, listWindows, getActiveWindow };
};

describe('prefetchShotWindows', () => {
  it('reads at prefetch time, and noteScreenshot uses that read instead of a second one', async () => {
    const { ctx, listWindows, getActiveWindow } = ctxWith();
    prefetchShotWindows(ctx);
    expect(listWindows).toHaveBeenCalledTimes(1);
    expect(getActiveWindow).toHaveBeenCalledTimes(1);
    expect(await noteScreenshot(ctx)).toMatch(/^Screenshot id: /);
    expect(listWindows).toHaveBeenCalledTimes(1);
    expect(getActiveWindow).toHaveBeenCalledTimes(1);
  });

  it('is used once: the next note reads again', async () => {
    const { ctx, listWindows } = ctxWith();
    prefetchShotWindows(ctx);
    await noteScreenshot(ctx);
    await noteScreenshot(ctx);
    expect(listWindows).toHaveBeenCalledTimes(2);
  });

  it('is not used for another context', async () => {
    const a = ctxWith(), b = ctxWith();
    prefetchShotWindows(a.ctx);
    await noteScreenshot(b.ctx);
    expect(b.listWindows).toHaveBeenCalledTimes(1);
  });

  it('a stale prefetch is dropped', async () => {
    const { ctx, listWindows } = ctxWith();
    vi.useFakeTimers();
    try {
      prefetchShotWindows(ctx);
      vi.setSystemTime(Date.now() + 6_000);
      await noteScreenshot(ctx);
    } finally { vi.useRealTimers(); }
    expect(listWindows).toHaveBeenCalledTimes(2);
  });
});
