/**
 * A reply typed on the pause card always reaches the agent. Driven through the real createMcpServer handlers:
 *   - an answer that lands while no call is waiting (the call was told "waiting", the agent moved on, the host
 *     cancelled the call) is put ahead of the NEXT tool call's result, any tool, exactly once
 *   - a re-call of the same pause (even with other options) takes it instead, and then nothing is handed over twice
 *   - a reply that arrives with nothing pending is logged (pause.reply_dropped), never silent
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import type { ChildProcess } from 'child_process';

vi.mock('@nut-tree-fork/nut-js', () => ({
  mouse: { config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn() },
  keyboard: { config: {}, type: vi.fn() },
  screen: { grab: vi.fn() },
  Button: { LEFT: 0 },
  Key: new Proxy({}, { get: (_t, p) => p }),
  Point: class { constructor(public x: number, public y: number) {} },
  Region: class { constructor(public left: number, public top: number, public width: number, public height: number) {} },
}));
vi.mock('sharp', () => ({
  default: vi.fn(() => ({
    resize: vi.fn().mockReturnThis(), png: vi.fn().mockReturnThis(), jpeg: vi.fn().mockReturnThis(),
    toBuffer: vi.fn().mockResolvedValue(Buffer.from('fake')),
  })),
}));
vi.mock('../surface/onboarding', () => ({
  hasConsent: () => true,
  writeConsentFile: vi.fn(),
  revokeConsent: vi.fn(),
  runOnboarding: vi.fn().mockResolvedValue(true),
}));

import { createMcpServer, type McpServerLike, type McpToolResult } from '../surface/mcp-server';
import { controlBanner } from '../core/banner';
import { pauseGate, describeSettled } from '../core/pause-gate';
import { bannerTarget, handleRealtimeNotification } from '../core/realtime-link';
import { logger } from '../core/observability/logger';
import type { ToolContext } from '../tools/registry';

type HandlerFn = (params: Record<string, unknown>, extra?: { signal?: AbortSignal }) => Promise<McpToolResult>;
const handlers = new Map<string, HandlerFn>();
vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => {
  class FakeMcpServer implements McpServerLike {
    constructor(_info: unknown, _opts: unknown) {}
    tool(name: string, _d: string, _s: Record<string, unknown>, _a: Record<string, unknown>, handler: HandlerFn): void { handlers.set(name, handler); }
    async connect(_t: unknown): Promise<void> {}
    server = { getClientCapabilities: () => undefined, elicitInput: () => undefined };
  }
  return { McpServer: FakeMcpServer };
});

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stdin = new PassThrough();
  kill(): boolean { this.emit('exit', 0); return true; }
}
const ctx = (): ToolContext => ({
  desktop: {} as never, a11y: {} as never, cdp: {} as never, platform: undefined,
  getMouseScaleFactor: () => 1, getScreenshotScaleFactor: () => 1, ensureInitialized: async () => {},
});
const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');
const system = (params: Record<string, unknown>, extra?: { signal?: AbortSignal }) => handlers.get('system')!(params, extra);
const pause = (params: Record<string, unknown>, extra?: { signal?: AbortSignal }) => system({ action: 'pause_for_user', ...params }, extra);
const other = () => system({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com' });
const flush = () => new Promise(r => setImmediate(r));

beforeEach(async () => {
  handlers.clear();
  delete process.env.CLAWD_NO_PAUSE;
  pauseGate.__resetForTests();
  controlBanner.__resetForTests();
  controlBanner.__setPlatformEnabledForTests(true);
  controlBanner.__setSpawnerForTests(() => new FakeChild() as unknown as ChildProcess);
  controlBanner.__setOutlineSpawnerForTests(() => new FakeChild() as unknown as ChildProcess);
  await createMcpServer({ ctx: ctx(), compact: true });
});

afterEach(() => {
  pauseGate.__resetForTests();
  controlBanner.__resetForTests();
  process.env.CLAWD_NO_PAUSE = '1';
  vi.restoreAllMocks();
});

describe('a reply nobody was waiting for reaches the agent on its next call', () => {
  it('is put ahead of another tool\'s next result, once', async () => {
    expect(JSON.parse(text(await pause({ message: 'Which account?', input: {}, timeout: 1 }))).status).toBe('waiting');
    pauseGate.answer('reply', 'user', 'the work one');
    const first = await other();
    expect(first.content[0]).toEqual({ type: 'text', text: 'The user answered your question on the clawdcursor card ("Which account?"): "the work one"' });
    expect(text(first)).toContain('mailto:a@b.com');
    expect(text(await other())).toBe('mailto:a@b.com');                    // not handed over twice
    expect(JSON.parse(text(await pause({ message: 'Which account?', timeout: 1 }))).status).toBe('waiting');   // a re-call asks again
  });

  it('a choice and a Resume are worded as the user\'s', async () => {
    await pause({ message: 'Proceed?', choices: ['Yes', 'No'], timeout: 1 });
    pauseGate.answer('choice', 'pill', undefined, 1);
    expect(text(await other())).toContain('The user chose "No" on the clawdcursor card ("Proceed?")');
    await pause({ message: 'Sign in', timeout: 1 });
    pauseGate.answer('resume', 'pill');
    expect(text(await other())).toContain('The user clicked Resume on the clawdcursor card ("Sign in"): that step is done');
  });

  it('End task is delivered as a stop', async () => {
    await pause({ message: 'Sign in', timeout: 1 });
    pauseGate.answer('end', 'pill');
    expect(text(await other())).toContain('The user clicked End task on the clawdcursor card: stop the task');
  });

  it('a re-call with other wording of the options takes it instead, and the next call gets nothing more', async () => {
    await pause({ message: 'Which account?', choices: ['Work', 'Home'], timeout: 1 });
    pauseGate.answer('choice', 'pill', undefined, 0);
    const again = JSON.parse(text(await pause({ message: 'Which account?', choices: ['Office', 'House'], timeout: 1 })));
    expect(again).toMatchObject({ status: 'replied', choice: 'Work' });
    expect(text(await other())).toBe('mailto:a@b.com');
  });

  it('a call the host cancelled stops waiting, and the answer that comes later is delivered', async () => {
    const abort = new AbortController();
    const call = pause({ message: 'Enter the code', input: {}, timeout: 30 }, { signal: abort.signal });
    await flush();
    expect(pauseGate.current()).not.toBeNull();
    abort.abort();
    await call;                                           // returned at once, not after 30 s
    expect(pauseGate.current()).not.toBeNull();           // the card stays
    pauseGate.answer('reply', 'user', '4821');
    expect(text(await other())).toContain('"4821"');
  });

  it('an answer that reaches a waiting call is not handed over again', async () => {
    const call = pause({ message: 'Proceed?', choices: ['Yes', 'No'], timeout: 5 });
    await flush();
    pauseGate.answer('choice', 'pill', undefined, 0);
    expect(JSON.parse(text(await call))).toMatchObject({ status: 'replied', choice: 'Yes' });
    expect(text(await other())).toBe('mailto:a@b.com');
  });

  it('is dropped with its session', async () => {
    await pause({ message: 'Which account?', input: {}, timeout: 1 });
    pauseGate.answer('reply', 'user', 'x');
    const owner = (pauseGate as unknown as { settled: Array<{ owner?: string }> }).settled[0].owner!;
    pauseGate.withdrawFor(owner);
    expect(text(await other())).toBe('mailto:a@b.com');
  });

  // Realtime's requests share one MCP session: what is kept for "the session's next call" would reach the NEXT request.
  describe('a request realtime stopped (realtime/requestEnd)', () => {
    const TOKEN = 't'.repeat(64);
    const rt = (method: string, params: Record<string, unknown> = {}) => handleRealtimeNotification({ method: `realtime/${method}`, params: { token: TOKEN, ...params } }, TOKEN, bannerTarget);

    it('the cancel reaches the server before the card\'s end: "End task" is not handed to the next request\'s first call', async () => {
      const abort = new AbortController();
      const call = pause({ message: 'Buy 10 shares?', choices: ['Buy', 'Cancel'], timeout: 30 }, { signal: abort.signal });
      await flush();
      const id = pauseGate.current()!.id;
      abort.abort();                                  // the stopped request's call is cancelled (the bridge)...
      await call;
      expect(rt('answer', { id, end: true })).toBe(true);   // ...then realtime ends its card...
      expect(rt('requestEnd')).toBe(true);            // ...and says the request is over
      expect(pauseGate.current()).toBeNull();
      expect(text(await other())).toBe('mailto:a@b.com');   // the next request's call: no "stop the task", no stale answer
    });

    it('the agent died with its card up: the card comes down, and a later call gets no answer from it', async () => {
      const abort = new AbortController();
      const call = pause({ message: 'Buy 10 shares?', choices: ['Buy', 'Cancel'], timeout: 30 }, { signal: abort.signal });
      await flush();
      abort.abort();
      await call;
      expect(pauseGate.current()).not.toBeNull();     // the host's cancel alone leaves the card (as for every host)
      expect(rt('requestEnd')).toBe(true);
      expect(pauseGate.current()).toBeNull();
      expect(pauseGate.answer('choice', 'pill', undefined, 0)).toMatchObject({ ok: false });   // nothing left to approve
      expect(text(await other())).toBe('mailto:a@b.com');
    });

    it('an answer already kept for the stopped request is dropped too; a card of realtime\'s own stays', async () => {
      await pause({ message: 'Which account?', input: {}, timeout: 1 });
      pauseGate.answer('reply', 'user', 'the work one');
      rt('requestEnd');
      expect(text(await other())).toBe('mailto:a@b.com');
      const own = pauseGate.requestWithReply({ message: 'Send the report?' });   // no MCP session asked: realtime's own card
      await flush();
      rt('requestEnd');
      expect(pauseGate.current()?.message).toBe('Send the report?');
      pauseGate.answer('resume', 'pill');
      expect((await own).outcome).toBe('resumed');
    });

    it('needs the token, and a target that cannot do it refuses', () => {
      expect(handleRealtimeNotification({ method: 'realtime/requestEnd', params: { token: 'x'.repeat(64) } }, TOKEN, bannerTarget)).toBe(false);
      expect(handleRealtimeNotification({ method: 'realtime/requestEnd', params: { token: TOKEN } }, TOKEN, { ...bannerTarget, requestEnd: undefined })).toBe(false);
    });
  });

  it('logs the delivery (how, never the text) and a reply with nothing pending', async () => {
    const info = vi.spyOn(logger, 'info');
    expect(pauseGate.answer('reply', 'pill', 'lost words')).toMatchObject({ ok: false });
    expect(info).toHaveBeenCalledWith('pause.reply_dropped', { kind: 'reply' });
    await pause({ message: 'Which account?', input: {}, timeout: 1 });
    pauseGate.answer('reply', 'user', 'secret words');
    await other();
    expect(info).toHaveBeenCalledWith('pause.reply_delivered', { via: 'next_call', outcome: 'replied' });
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/secret words|lost words/);
  });
});

describe('describeSettled', () => {
  it('quotes the message and the reply as JSON strings, so a quote in them cannot break out', () => {
    const t = describeSettled({ message: 'Say "hi"', result: { outcome: 'replied', reply: 'a "b"\nc' }, at: 0, deliver: true });
    expect(t).toBe('The user answered your question on the clawdcursor card ("Say \\"hi\\""): "a \\"b\\"\\nc"');
  });
  it('a done_when detection is reported as observed on screen, not as the user clicking Resume', () => {
    const t = describeSettled({ message: 'Sign in', result: { outcome: 'resumed', detected: true }, at: 0, deliver: true });
    expect(t).toContain('observed on screen');
    expect(t).toContain('not a confirmation by the user');
    expect(t).not.toContain('clicked Resume');
    expect(describeSettled({ message: 'Sign in', result: { outcome: 'resumed' }, at: 0, deliver: true })).toContain('clicked Resume');
  });
});
