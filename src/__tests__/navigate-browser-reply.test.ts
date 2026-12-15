/**
 * navigate_browser's reply must not claim a page it did not reach (#515): when
 * the final URL is on a different host than the one asked for (a redirect, a
 * check page), the reply says so, and the title is the navigated tab's own.
 */
import { describe, it, expect, vi } from 'vitest';
import { getOrchestrationTools } from '../tools/orchestration';
import type { ToolContext } from '../tools/types';

function ctxFor(nav: { value: string; title?: string }, activeTitle = 'Old page') {
  return {
    ensureInitialized: vi.fn().mockResolvedValue(undefined),
    a11y: { invalidateCache: vi.fn() },
    cdp: {
      ensureConnected: vi.fn(async () => true),
      navigate: vi.fn(async () => ({ success: true, method: 'goto', ...nav })),
      getTitle: vi.fn(async () => activeTitle),
      getConnectionMode: () => 'dedicated',
    },
  } as unknown as ToolContext;
}

const tool = () => getOrchestrationTools().find(t => t.name === 'navigate_browser')!;

describe('navigate_browser reply', () => {
  it('same host: keeps the plain reply', async () => {
    const r = await tool().handler({ url: 'https://example.com/a' }, ctxFor({ value: 'https://example.com/a', title: 'A' }));
    expect(r.text).toMatch(/^Navigated to: .*A.* at .*https:\/\/example\.com\/a/);
    expect(r.text).not.toMatch(/landed on/);
  });

  it('http to https upgrade on the same host is not reported as a miss', async () => {
    const r = await tool().handler({ url: 'http://example.com/' }, ctxFor({ value: 'https://example.com/', title: 'A' }));
    expect(r.text).not.toMatch(/landed on/);
  });

  it('different host: says where it landed and what was asked', async () => {
    const r = await tool().handler({ url: 'https://shop.example.com/x' }, ctxFor({ value: 'https://challenge.other.net/check', title: 'Just a moment' }));
    expect(r.text).toMatch(/landed on .*https:\/\/challenge\.other\.net\/check.*, not .*https:\/\/shop\.example\.com\/x/);
  });

  it('title comes from the navigated tab, not the active page', async () => {
    const r = await tool().handler({ url: 'https://example.com/a' }, ctxFor({ value: 'https://example.com/a', title: 'Fresh' }, 'Stale previous page'));
    expect(r.text).toContain('Fresh');
    expect(r.text).not.toContain('Stale previous page');
  });
});
