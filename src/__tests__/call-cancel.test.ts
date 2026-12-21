/**
 * A call its host cancelled never acts again (control.ts callCancelled).
 *
 * Found live (2026-12-20, realtime with Codex): the person stopped a request by voice and realtime killed the agent, but the
 * agent's batch was already in the server, waiting on the pill's Pause. Thirty seconds later the Resume let it go on. Its
 * first step failed only because another window was in front by then.
 *
 * Two levels: the input guard with a fake desktop (as user-turn.test.ts), and the real MCP server with the SDK's own
 * client, whose abort is what a host's cancel is on the wire (notifications/cancelled).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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
vi.mock('../surface/onboarding', () => ({
  hasConsent: () => true, writeConsentFile: vi.fn(), revokeConsent: vi.fn(), runOnboarding: vi.fn().mockResolvedValue(true),
}));
/** Called when a tool call returns (mcp-server.ts releasePill): how the tests know a cancelled call has ended. */
const callEnded = vi.fn();
vi.mock('../core/banner', () => ({
  controlBanner: { touch: vi.fn(), hold: vi.fn(() => callEnded), pin: vi.fn(), unpin: vi.fn(), isVisible: vi.fn(), overlayPids: vi.fn(() => []) },
}));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../surface/mcp-server';
import type { ToolContext } from '../tools/registry';
import {
  __setControlDirForTests, __setForegroundReaderForTests, __setIdleReaderForTests, turnTiming, holdControl, releaseHold, isHeld, isStopped,
  takeover, sleepUnlessStopped, stoppedText, callCancelled, withTurnBudget, isGuardRefusal, CANCELLED_TEXT, STOPPED_TEXT,
} from '../core/control';
import { guardInputMethods, ownInputAt, _resetHeldKeys } from '../platform/pointer-guard';
import { classifyResult } from '../core/result-codes';
import { refusalCardMessage } from '../core/refusal-card';

const PAINT = { processId: 100, processName: 'mspaint' };
const DEFAULTS = { ...turnTiming };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const refused = (p: Promise<unknown>): Promise<Error> => p.then(() => new Error('not refused: the act went through'), e => e as Error);
const until = async (ok: () => boolean, ms = 3000) => { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await sleep(5); expect(ok()).toBe(true); };

let dir: string;
let typing: boolean;
let userAt: number;

function fakeDesktop() {
  const sent: string[] = [];
  return guardInputMethods({
    sent,
    async mouseClick(x: number, y: number) { sent.push(`click ${x},${y}`); },
    async keyPress(k: string) { sent.push(`key ${k}`); },
    async invokeElement(o: { name: string; processId?: number }) { sent.push(`invoke ${o.name}`); return { success: true }; },
    async evaluate(js: string) { sent.push(`js ${js}`); },
  });
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-cancel-'));
  __setControlDirForTests(dir);
  __setForegroundReaderForTests(async () => PAINT);
  Object.assign(turnTiming, { idleMs: 40, frontQuietMs: 300, waitMs: 5000, pollMs: 5, graceMs: 30 });
  typing = false;
  userAt = 0;
  __setIdleReaderForTests(async () => {
    if (typing) userAt = Date.now();
    const last = Math.max(userAt, ownInputAt());
    return { tick: last, idleMs: Date.now() - last };
  });
  callEnded.mockClear();
  await sleep(120);   // the last test's own input is past the slack the idle check allows for it
});
afterEach(() => {
  _resetHeldKeys();
  __setIdleReaderForTests(null);
  Object.assign(turnTiming, DEFAULTS);
  __setControlDirForTests(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a cancelled call at the input guard', () => {
  it('the log of 2026-12-20: an act waiting on the Pause, the cancel, then Resume: the wait ends at the cancel and nothing is sent', async () => {
    const d = fakeDesktop();
    const host = new AbortController();
    holdControl('pill');
    const t0 = Date.now();
    const drag = withTurnBudget(() => refused(d.mouseClick(300, 200)), host.signal);
    await sleep(40);
    expect(d.sent).toEqual([]);          // waiting on the hold
    host.abort();                        // realtime stopped the request: its agent is gone
    const err = await drag;              // ends now, while still held: not at the Resume
    expect(err.message).toBe(CANCELLED_TEXT);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(isHeld()).toBe(true);         // the person's Pause is theirs: a cancel does not end it
    releaseHold('pill');
    await sleep(60);
    expect(d.sent).toEqual([]);
    expect(isStopped()).toBe(false);     // and it stopped nobody else
  });

  it('every kind of act is refused once the call is cancelled: input, a pointer move target, an act by name, a page script', async () => {
    const d = fakeDesktop();
    const host = new AbortController();
    host.abort();
    await withTurnBudget(async () => {
      for (const act of [() => d.mouseClick(1, 1), () => d.keyPress('Return'), () => d.invokeElement({ name: 'Buy', processId: 7 }), () => d.evaluate('1')]) {
        expect((await refused(act())).message).toBe(CANCELLED_TEXT);
      }
    }, host.signal);
    expect(d.sent).toEqual([]);
  });

  it('only that call: another call waiting on the same Pause goes on at the Resume, and so does the next one', async () => {
    const d = fakeDesktop();
    const old = new AbortController();
    holdControl('pill');
    const stale = withTurnBudget(() => refused(d.mouseClick(1, 1)), old.signal);
    const other = withTurnBudget(() => d.mouseClick(2, 2), new AbortController().signal);
    await sleep(30);
    old.abort();
    expect((await stale).message).toBe(CANCELLED_TEXT);
    releaseHold('pill');
    await other;
    await withTurnBudget(() => d.keyPress('a'), new AbortController().signal);   // the next request's call
    await d.keyPress('b');                                                       // and one outside any call
    expect(d.sent).toEqual(['click 2,2', 'key a', 'key b']);
  });

  it('a wait for the user to be idle (a takeover) ends at the cancel', async () => {
    typing = true;
    const host = new AbortController();
    const t0 = Date.now();
    const wait = withTurnBudget(() => refused(takeover()), host.signal);
    await sleep(40);
    host.abort();
    expect((await wait).message).toBe(CANCELLED_TEXT);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('a sleep ends at the cancel, and says cancelled, not stopped by the user', async () => {
    const host = new AbortController();
    setTimeout(() => host.abort(), 30);
    const t0 = Date.now();
    const out = await withTurnBudget(async () => ({ cut: await sleepUnlessStopped(30_000), text: stoppedText(), cancelled: callCancelled() }), host.signal);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(out).toEqual({ cut: true, text: CANCELLED_TEXT, cancelled: true });
    expect(callCancelled()).toBe(false);   // outside the call
    expect(stoppedText()).toBe(STOPPED_TEXT);
  });

  it('is a guard refusal (a tool must not try another way), reads as refused, and raises no card', () => {
    expect(isGuardRefusal(new Error(CANCELLED_TEXT))).toBe(true);
    const c = classifyResult(`computer: ${CANCELLED_TEXT}`, true, true, 'mcp');
    expect(c).toMatchObject({ outcome: 'refused', code: 'STOPPED' });
    expect(c?.hint).toMatch(/cancelled this call/);
    expect(c?.next).toBeUndefined();   // not "ask the user for control back": the user stopped nothing
    expect(refusalCardMessage(c?.code, CANCELLED_TEXT)).toBeNull();
  });
});

describe('a cancelled call over MCP (the SDK client\'s abort is the host\'s cancel)', () => {
  let client: Client;
  let pressed: string[];

  beforeEach(async () => {
    pressed = [];
    const platform = guardInputMethods({
      async keyPress(k: string) { pressed.push(k); },
      async getActiveWindow() { return { ...PAINT, title: 'Untitled - Paint' }; },
    });
    const ctx: ToolContext = {
      desktop: {} as any, a11y: {} as any, cdp: {} as any, platform: platform as any,
      getMouseScaleFactor: () => 1, getScreenshotScaleFactor: () => 1, ensureInitialized: async () => {},
    };
    const { server } = await createMcpServer({ ctx, compact: true });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await (server as any).connect(a);
    client = new Client({ name: 'cancel-test', version: '0' });
    await client.connect(b);
  });
  afterEach(async () => { await client.close(); });

  const key = (k: string) => ({ name: 'computer', arguments: { action: 'key', key: k } });
  const call = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
    client.callTool({ name, arguments: args }, undefined, signal ? { signal } : undefined);
  const textOf = (r: unknown) => ((r as { content: { text?: string }[] }).content).map(c => c.text ?? '').join('\n');

  it('a batch waiting on the Pause, the host cancels, the person clicks Resume: no step runs', async () => {
    holdControl('pill');
    const host = new AbortController();
    const batch = call('batch', { steps: [key('a'), key('b'), key('c')] }, host.signal).catch(e => e as Error);
    await sleep(80);
    expect(callEnded).not.toHaveBeenCalled();   // in the server, waiting on the hold
    host.abort();
    expect(await batch).toBeInstanceOf(Error);  // the host's side of the call is over
    await until(() => callEnded.mock.calls.length === 1);   // and the server's side ended too, while still held
    expect(isHeld()).toBe(true);
    releaseHold('pill');
    await sleep(80);
    expect(pressed).toEqual([]);

    // The next request's call is not affected.
    const next = await call('batch', { steps: [key('x')] });
    expect(pressed).toEqual(['x']);
    expect(next.isError).toBeFalsy();
  });

  it('a batch in a wait step when the host cancels: the wait ends and the steps after it never run', async () => {
    const host = new AbortController();
    const batch = call('batch', { steps: [key('a'), { name: 'computer', arguments: { action: 'wait', seconds: 30 } }, key('b'), { name: 'accessibility', arguments: { action: 'read_tree' } }] }, host.signal).catch(e => e as Error);
    await until(() => pressed.length === 1);
    await sleep(500);                            // step 1 is done: the batch is in its 30 s wait
    expect(callEnded).not.toHaveBeenCalled();
    const t0 = Date.now();
    host.abort();
    await batch;
    await until(() => callEnded.mock.calls.length === 1);
    expect(Date.now() - t0).toBeLessThan(2000);  // the wait ended at the cancel
    await sleep(40);
    expect(pressed).toEqual(['a']);
  });

  it('a call that was not cancelled is as before', async () => {
    const r = await call('computer', { action: 'key', key: 'q' }, new AbortController().signal);
    expect(pressed).toEqual(['q']);
    expect(textOf(r)).not.toMatch(/cancelled/);
  });
});
