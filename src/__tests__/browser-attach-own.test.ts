/**
 * #532: the browser tools answered NOT_CONNECTED while the agent's OWN browser was already listening on the agent CDP
 * port (the startup connect tried the user's port 9223; no read retried). A browser read now makes ONE attach attempt on
 * AGENT_CDP_PORT first, and says not-connected only when that fails too. It never launches and never touches the
 * user's port. A real CDPDriver is used with only connect / isConnected / the page read stubbed — nothing is launched.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@nut-tree-fork/nut-js', () => ({
  mouse: { config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn() },
  keyboard: { config: {}, type: vi.fn() },
  screen: { grab: vi.fn() },
  Button: { LEFT: 0 },
  Key: new Proxy({}, { get: (_t, p) => p }),
  Point: class { constructor(public x: number, public y: number) {} },
  Region: class { constructor(public left: number, public top: number, public width: number, public height: number) {} },
}));

import { CDPDriver } from '../platform/cdp-driver';
import { AGENT_CDP_PORT } from '../platform/browser-config';
import { getCompactTools } from '../tools/compact';
import { buildUnifiedTools } from '../tools/projected/tools';
import { classifyResult, renderResultLine } from '../core/result-codes';
import { resultCallsAsProse } from '../tools/call-prose';
import type { ToolContext } from '../tools/types';
import type { AgentToolContext } from '../tools/projected/types';
import { makeMockPlatform } from './helpers/mock-platform';

/** A real driver; `agentPortAnswers` says whether a browser listens on the agent port. */
function driver(agentPortAnswers: boolean, alreadyConnected = false) {
  const d = new CDPDriver();
  let connected = alreadyConnected;
  const connect = vi.spyOn(d, 'connect').mockImplementation(async (port?: number) => {
    if (port === AGENT_CDP_PORT && agentPortAnswers) { connected = true; return true; }
    return false;
  });
  vi.spyOn(d, 'isConnected').mockImplementation(async () => connected);
  const ensureConnected = vi.spyOn(d, 'ensureConnected');
  vi.spyOn(d, 'getPageContext').mockResolvedValue('PAGE "Form" at http://localhost/f\nINTERACTIVE ELEMENTS (1)');
  return { d, connect, ensureConnected };
}

function ctxOf(cdp: CDPDriver): ToolContext {
  return {
    desktop: { getScreenSize: vi.fn().mockReturnValue({ width: 1920, height: 1080 }) },
    a11y: { invalidateCache: vi.fn() },
    cdp,
    platform: makeMockPlatform(),
    getMouseScaleFactor: () => 1,
    getScreenshotScaleFactor: () => 1,
    ensureInitialized: vi.fn().mockResolvedValue(undefined),
  } as unknown as ToolContext;
}

const pageContext = (ctx: ToolContext) => getCompactTools().find(t => t.name === 'browser')!.handler({ action: 'page_context' }, ctx);
const projectedRead = (ctx: ToolContext) => buildUnifiedTools().find(t => t.name === 'browser_read')!.execute({}, ctx as unknown as AgentToolContext);

describe('a browser read attaches to the agent\'s own browser', () => {
  it('not connected, agent port answers: page_context returns the page, connect(AGENT_CDP_PORT) only', async () => {
    const { d, connect, ensureConnected } = driver(true);
    const r = await pageContext(ctxOf(d));
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain('INTERACTIVE ELEMENTS (1)');
    expect(connect.mock.calls.map(c => c[0])).toEqual([AGENT_CDP_PORT]);
    // Quiet, and short: a port held by something else must not stall every read for connect's full 15 s.
    expect(connect.mock.calls[0][1]).toEqual({ quiet: true, timeoutMs: 3_000 });
    expect(ensureConnected).not.toHaveBeenCalled();
  });

  it('the projected browser_read attaches the same way', async () => {
    const { d, connect } = driver(true);
    const r = await projectedRead(ctxOf(d));
    expect(r.success).toBe(true);
    expect(r.text).toContain('INTERACTIVE ELEMENTS (1)');
    expect(connect.mock.calls.map(c => c[0])).toEqual([AGENT_CDP_PORT]);
  });

  it('agent port silent: not-connected error; the footer names connect, not a navigate to "<url>"', async () => {
    const { d, connect, ensureConnected } = driver(false);
    const r = await pageContext(ctxOf(d));
    expect(r.isError).toBe(true);
    expect(connect.mock.calls.map(c => c[0])).toEqual([AGENT_CDP_PORT]);
    expect(ensureConnected).not.toHaveBeenCalled();
    const c = classifyResult(r.text, true, false)!;
    expect(c.code).toBe('NOT_CONNECTED');
    expect(c.next).toContain('"connect"');
    expect(renderResultLine(c)).not.toMatch(/<url>|navigate/);
    // On the granular surface the next call is the tool that exists there.
    expect(resultCallsAsProse(renderResultLine(c), 'granular')).toContain('cdp_connect');
  });

  it('projected browser_read: silent agent port gives the not-connected answer', async () => {
    const { d } = driver(false);
    const r = await projectedRead(ctxOf(d));
    expect(r.success).toBe(false);
    expect(r.text).toMatch(/not connected/);
  });

  it('never attaches to the user\'s port and never launches', async () => {
    const { d, connect, ensureConnected } = driver(false);
    await pageContext(ctxOf(d));
    await projectedRead(ctxOf(d));
    for (const [port] of connect.mock.calls) expect(port).toBe(AGENT_CDP_PORT);
    expect(connect).not.toHaveBeenCalledWith(undefined);
    expect(connect).not.toHaveBeenCalledWith(9223);
    expect(ensureConnected).not.toHaveBeenCalled();
  });

  it('already connected: no connect call at all', async () => {
    const { d, connect } = driver(true, true);
    const r = await pageContext(ctxOf(d));
    expect(r.text).toContain('INTERACTIVE ELEMENTS (1)');
    expect(await d.attachOwn()).toBe(true);
    expect(connect).not.toHaveBeenCalled();
  });
});
