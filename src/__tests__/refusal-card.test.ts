/**
 * The server opens the pause card itself for a refusal only the user can clear (secure input, a system dialog holding the
 * keyboard, a locked screen, a denied Screen Recording permission), and returns the answer in the same result.
 * Driven through the real createMcpServer handlers, with a tool that refuses.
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
import { pauseGate } from '../core/pause-gate';
import { askForRefusal, refusalCardMessage, REFUSAL_WAIT_MS } from '../core/refusal-card';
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

// What a refusing tool says: the platform layer's own wording (mac-secure-input.ts, mac-ax.ts, the capture path).
const REFUSALS = {
  SECURE_INPUT: { says: 'secure input is on (held by Safari, pid 411): macOS sends keys and focus only to it. Close or leave the password field in Safari, then try again.', card: 'Leave the password field in Safari, then click Resume' },
  KEYBOARD_OWNED: { says: 'A system dialog owns the keyboard: "SecurityAgent" (pid 9) is frontmost. Answer it first.', card: 'Close the system dialog that has the keyboard, then click Resume' },
  SCREEN_LOCKED: { says: 'The screen is locked — the lock screen (loginwindow) owns the keyboard. Unlock the Mac, then retry.', card: 'Unlock the screen, then click Resume' },
  CAPTURE_DENIED: { says: 'screen recording permission denied for this app', card: 'Grant Screen Recording to the app running clawdcursor (System Settings → Privacy & Security), then click Resume' },
} as const;

let refusal: string;
vi.mock('../tools/registry', async importOriginal => {
  const real = await importOriginal<typeof import('../tools/registry')>();
  const wrap = <T extends { name: string }>(tools: T[]): T[] => tools.map(t => t.name === 'system'
    ? { ...t, handler: async (p: Record<string, unknown>, c: unknown) => p.action === 'refuse_me' ? { text: refusal, isError: true } : (t as unknown as { handler: (...a: unknown[]) => unknown }).handler(p, c) }
    : t);
  return { ...real, getCompactSurface: () => wrap(real.getCompactSurface() as never) };
});

const ctx = (): ToolContext => ({
  desktop: {} as never, a11y: {} as never, cdp: {} as never, platform: undefined,
  getMouseScaleFactor: () => 1, getScreenshotScaleFactor: () => 1, ensureInitialized: async () => {},
});
const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');
const system = (p: Record<string, unknown>) => handlers.get('system')!(p);
const flush = () => new Promise(r => setImmediate(r));
const pills: FakeChild[] = [];
const say = (line: string) => pills.filter(p => !(p as unknown as { dead?: boolean }).dead).slice(-1)[0].stdout.write(line + '\n');

beforeEach(async () => {
  handlers.clear();
  pills.length = 0;
  delete process.env.CLAWD_NO_PAUSE;
  delete process.env.CLAWD_FENCE_PIDS;
  pauseGate.__resetForTests();
  controlBanner.__resetForTests();
  controlBanner.__setPlatformEnabledForTests(true);
  controlBanner.__setSpawnerForTests(() => { const c = new FakeChild(); pills.push(c); return c as unknown as ChildProcess; });
  controlBanner.__setOutlineSpawnerForTests(() => new FakeChild() as unknown as ChildProcess);
  await createMcpServer({ ctx: ctx(), compact: true });
});

afterEach(() => {
  delete process.env.CLAWD_FENCE_PIDS;
  pauseGate.__resetForTests();
  controlBanner.__resetForTests();
  process.env.CLAWD_NO_PAUSE = '1';
  vi.useRealTimers();
});

describe('the server asks on the card for a step only the user can do', () => {
  for (const [code, { says, card }] of Object.entries(REFUSALS)) {
    it(`${code}: opens the card with the server's text and returns the answer in the same result`, async () => {
      refusal = says;
      const call = system({ action: 'refuse_me' });
      await flush();
      expect(pauseGate.current()?.message).toBe(card);
      say('BANNER_RESUME');
      const out = text(await call);
      expect(out).toContain(says);                                          // the refusal stays, so the agent knows what to retry
      expect(out).toContain(`clawdcursor (the server, not you) asked the user on the card: ${JSON.stringify(card)}. They clicked Resume.`);
      expect(out).toContain('retry it now');
      expect(pauseGate.current()).toBeNull();
    });
  }

  it('a typed answer comes back as the user\'s words', async () => {
    refusal = REFUSALS.SCREEN_LOCKED.says;
    const call = system({ action: 'refuse_me' });
    await flush();
    pauseGate.answer('reply', 'pill', 'unlocked it');
    expect(text(await call)).toContain('They answered: "unlocked it".');
  });

  it('End task says stop', async () => {
    refusal = REFUSALS.SCREEN_LOCKED.says;
    const call = system({ action: 'refuse_me' });
    await flush();
    pauseGate.answer('end', 'pill');
    expect(text(await call)).toContain('They clicked End task: stop the task');
  });

  it('still waiting: says how to keep waiting (a re-call by message re-attaches), and the answer then reaches the agent', async () => {
    vi.useFakeTimers();
    refusal = REFUSALS.KEYBOARD_OWNED.says;
    const call = system({ action: 'refuse_me' });
    await vi.advanceTimersByTimeAsync(REFUSAL_WAIT_MS + 10);
    const out = text(await call);
    expect(out).toContain(`still on screen: call system pause_for_user with message ${JSON.stringify(REFUSALS.KEYBOARD_OWNED.card)} to keep waiting`);
    vi.useRealTimers();
    expect(pauseGate.current()).not.toBeNull();                              // the card stays
    pauseGate.answer('resume', 'pill');
    const again = JSON.parse(text(await system({ action: 'pause_for_user', message: REFUSALS.KEYBOARD_OWNED.card, timeout: 1 })));
    expect(again).toMatchObject({ status: 'resumed', confirmedByUser: true });
  });

  it('waits only for what is left of the call\'s time (a host limits a call to ~60 s), and at least 1 s', async () => {
    vi.useFakeTimers();
    const short = askForRefusal(REFUSALS.KEYBOARD_OWNED.says, true, 5_000);   // the call already used ~40 s
    let done = false;
    void short.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await short).toContain('still on screen');
    pauseGate.__resetForTests();
    const spent = askForRefusal(REFUSALS.SCREEN_LOCKED.says, true, -20_000);   // nothing left: the card still shows, briefly
    await vi.advanceTimersByTimeAsync(1_010);
    expect(await spent).toContain('still on screen');
    vi.useRealTimers();
  });

  it('never opens a second card while one is pending', async () => {
    const first = system({ action: 'pause_for_user', message: 'Sign in to X', timeout: 1 });
    await flush();
    refusal = REFUSALS.SCREEN_LOCKED.says;
    const out = text(await system({ action: 'refuse_me' }));
    expect(out).not.toMatch(/asked the user on the card/);
    expect(pauseGate.current()?.message).toBe('Sign in to X');
    // ...and the refusal itself, reaching the server while a card is up (another process's, or one raised meanwhile), asks nothing
    expect(await askForRefusal(REFUSALS.SCREEN_LOCKED.says, true)).toBeNull();
    expect(pauseGate.current()?.message).toBe('Sign in to X');
    await first;
  });

  it('opens nothing under the test fence, or when the overlay is off', async () => {
    refusal = REFUSALS.SECURE_INPUT.says;
    process.env.CLAWD_FENCE_PIDS = '123';
    expect(text(await system({ action: 'refuse_me' }))).not.toMatch(/asked the user on the card/);
    expect(pauseGate.current()).toBeNull();
    delete process.env.CLAWD_FENCE_PIDS;
    process.env.CLAWD_NO_PAUSE = '1';
    expect(text(await system({ action: 'refuse_me' }))).not.toMatch(/asked the user on the card/);
    expect(pauseGate.current()).toBeNull();
  });

  it('does not open a card for a refusal where the user already has the desktop, or for an ordinary failure', async () => {
    for (const says of [
      'the user is using the computer — nothing was sent',
      'paused by the user — they have the desktop. Call again.',
      'stopped by the user — they took control back',
      'element not found: Save',
    ]) {
      refusal = says;
      expect(text(await system({ action: 'refuse_me' }))).not.toMatch(/asked the user on the card/);
    }
    expect(pauseGate.current()).toBeNull();
  });

  it('refusalCardMessage: secure input without a named holder still asks', () => {
    expect(refusalCardMessage('SECURE_INPUT', 'secure input is on (the app holding it could not be found)')).toBe('Leave the password field, then click Resume');
    expect(refusalCardMessage('PAUSED', 'x')).toBeNull();
    expect(refusalCardMessage('USER_ACTIVE', 'x')).toBeNull();
  });
});
