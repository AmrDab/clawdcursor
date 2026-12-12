/**
 * The MCP wrapper ends every action result and every error with one line: confirmed / unverified / refused / failed,
 * plus a code, hint and next call for failures (result-codes.ts). Driven through the real createMcpServer handlers.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock heavy native deps (required by tool registry on import) ─────────────
vi.mock('@nut-tree-fork/nut-js', () => ({
  mouse: { config: {}, move: vi.fn(), click: vi.fn(), setPosition: vi.fn() },
  keyboard: { config: {}, type: vi.fn() },
  screen: { grab: vi.fn() },
  Button: { LEFT: 0 },
  Key: new Proxy({}, { get: (_t, p) => p }),
  Point: class { constructor(public x: number, public y: number) {} },
  Region: class {
    constructor(
      public left: number,
      public top: number,
      public width: number,
      public height: number,
    ) {}
  },
}));

vi.mock('sharp', () => ({
  default: vi.fn(() => ({
    resize: vi.fn().mockReturnThis(),
    png: vi.fn().mockReturnThis(),
    jpeg: vi.fn().mockReturnThis(),
    toBuffer: vi.fn().mockResolvedValue(Buffer.from('fake')),
  })),
}));

// ── The key mock: control hasConsent() return value per test ─────────────────
const mockHasConsent = vi.fn<() => boolean>();
vi.mock('../surface/onboarding', () => ({
  hasConsent: () => mockHasConsent(),
  writeConsentFile: vi.fn(),
  revokeConsent: vi.fn(),
  runOnboarding: vi.fn().mockResolvedValue(true),
}));

// ── Mock controlBanner so touch() is a no-op ────────────────────────────────
vi.mock('../core/banner', () => ({
  controlBanner: { touch: vi.fn(), hold: vi.fn(() => () => {}), pin: vi.fn(), unpin: vi.fn(), isVisible: vi.fn(), overlayPids: vi.fn(() => [4242]) },
}));

import { createMcpServer, type McpServerLike, type McpToolResult } from '../surface/mcp-server';
import type { ToolContext } from '../tools/registry';
import { logger } from '../core/observability/logger';
import * as path from 'path';

// ── Minimal fake ToolContext — matches mcp-server.test.ts fakeCtx() ──────────
function fakeCtx(): ToolContext {
  return {
    desktop: {} as any,
    a11y: {} as any,
    cdp: {} as any,
    platform: undefined,
    getMouseScaleFactor: () => 1,
    getScreenshotScaleFactor: () => 1,
    ensureInitialized: async () => {},
  };
}

// ── Capture handlers via a fake McpServer ────────────────────────────────────
// createMcpServer dynamically imports the SDK's McpServer. We intercept by
// mocking the SDK so our fake constructor is used instead.
type HandlerFn = (params: Record<string, unknown>) => Promise<McpToolResult>;
const capturedHandlers = new Map<string, HandlerFn>();
// The host's side of MCP elicitation (the low-level server under McpServer).
// Default: a host without elicitation support, so older tests are unaffected.
const mockClientCaps = vi.fn<() => Record<string, unknown> | undefined>(() => undefined);
const mockElicitInput = vi.fn();

vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => {
  class FakeMcpServer implements McpServerLike {
    constructor(_info: unknown, _opts: unknown) {}
    tool(
      name: string,
      _description: string,
      _schema: Record<string, unknown>,
      _annotations: Record<string, unknown>,
      handler: HandlerFn,
    ): void {
      capturedHandlers.set(name, handler);
    }
    async connect(_transport: unknown): Promise<void> {}
    server = {
      getClientCapabilities: () => mockClientCaps(),
      elicitInput: (params: unknown) => mockElicitInput(params),
    };
  }
  return { McpServer: FakeMcpServer };
});

describe('MCP results carry an outcome line', () => {
  beforeEach(() => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
  });

  async function handler(name: string): Promise<HandlerFn> {
    await createMcpServer({ ctx: fakeCtx(), compact: true });
    const h = capturedHandlers.get(name);
    expect(h).toBeTruthy();
    return h!;
  }
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');

  it('no consent → refused · CONSENT_REQUIRED', async () => {
    mockHasConsent.mockReturnValue(false);
    const r = await (await handler('computer'))({ action: 'click', x: 1, y: 1 });
    expect(text(r)).toMatch(/\n\[refused · CONSENT_REQUIRED · hint: /);
  });

  it('a bad action → failed · INVALID_ARGS (nothing ran)', async () => {
    const r = await (await handler('computer'))({ action: 'clik' });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/\[failed · INVALID_ARGS · hint: fix the arguments; nothing ran\]$/);
  });

  it('a value a caller will use (build_uri\'s URI) comes back exactly as built — no line appended', async () => {
    const r = await (await handler('system'))({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com' });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe('mailto:a@b.com');
  });

  it('exactly one outcome line per result', async () => {
    const r = await (await handler('computer'))({ action: 'clik' });
    expect(text(r).match(/\n\[(?:failed|refused|confirmed|unverified)/g)?.length).toBe(1);
  });
});


describe('a browser snapshot ref through the MCP wrapper', () => {
  beforeEach(() => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
  });
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');

  it('a stale ref ends with failed · STALE_REF, whose next step is a new browser snapshot (not compile_ui)', async () => {
    const cdp = {
      isConnected: async () => true,
      refAct: async (ref: string) => ({ success: false, error: `browser ref ${ref} rejected: the page navigated since the snapshot. Nothing was done. Take a new snapshot: browser {"action":"snapshot"}` }),
    };
    await createMcpServer({ ctx: { ...fakeCtx(), cdp: cdp as any }, compact: true });
    const r = await capturedHandlers.get('browser')!({ action: 'check', ref: 'e12' });
    expect(r.isError).toBe(true);
    const t = text(r);
    expect(t).toMatch(/^browser ref e12 rejected: the page navigated/);
    expect(t).toMatch(/\n\[failed · STALE_REF · hint: that ref is not from the current browser snapshot; nothing was done; take a new one · next: [^\]]*snapshot[^\]]*\]$/);
    expect(t).not.toMatch(/compile_ui/);
  });
});


describe('screenshot-bound clicks through the MCP wrapper', () => {
  beforeEach(async () => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
    (await import('../core/screen-binding')).__resetShotsForTests();
  });

  function ctxWithFront(front: { processId: number; title: string; handle?: number }) {
    const state = { front, windows: [front] as Array<{ processId: number; title: string; handle?: number }> };
    const ctx = { ...fakeCtx(), platform: {
      getActiveWindow: vi.fn(async () => state.front),
      listWindows: vi.fn(async () => state.windows),
    } as any };
    return { state, ctx };
  }
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');
  const app = { processId: 1, title: 'App', handle: 11 };

  it('an image click with no screenshot is refused before anything moves', async () => {
    const { ctx } = ctxWithFront(app);
    await createMcpServer({ ctx, compact: true });
    const r = await capturedHandlers.get('computer')!({ action: 'click', x: 10, y: 10 });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/none has been taken[\s\S]*\[refused · STALE_SCREENSHOT/);
  });

  it('a dialog opened after the screenshot → the next image click is refused; space:"screen" is not checked', async () => {
    const { state, ctx } = ctxWithFront(app);
    await createMcpServer({ ctx, compact: true });
    (await import('../core/screen-binding')).recordShot(state.windows);   // as computer screenshot does
    state.front = { processId: 1, title: 'Delete file?', handle: 12 };
    const refused = await capturedHandlers.get('computer')!({ action: 'click', x: 10, y: 10 });
    expect(text(refused)).toMatch(/a window that was not on screenshot s1 is in front/);
    const screen = await capturedHandlers.get('computer')!({ action: 'click', x: 10, y: 10, space: 'screen' });
    expect(text(screen)).not.toMatch(/STALE_SCREENSHOT/);
  });

  it('a click naming an older screenshot is refused', async () => {
    const { state, ctx } = ctxWithFront(app);
    await createMcpServer({ ctx, compact: true });
    const sb = await import('../core/screen-binding');
    sb.recordShot(state.windows);
    sb.recordShot(state.windows);
    const r = await capturedHandlers.get('computer')!({ action: 'click', x: 1, y: 1, shot: 's1' });
    expect(text(r)).toMatch(/older screenshot; the latest is s2/);
  });

  it('a batch stops at the image click when a new window came up under it', async () => {
    const { state, ctx } = ctxWithFront(app);
    await createMcpServer({ ctx, compact: true });
    (await import('../core/screen-binding')).recordShot(state.windows);
    state.front = { processId: 2, title: 'Other', handle: 22 };
    const r = await capturedHandlers.get('batch')!({ steps: [{ name: 'computer', arguments: { action: 'click', x: 1, y: 1 } }] });
    expect(text(r)).toMatch(/a window that was not on screenshot s1 is in front/);
  });

  it('a window that was on the screenshot coming to the front is NOT a refusal (click into the app)', async () => {
    const { state, ctx } = ctxWithFront(app);
    state.windows = [{ processId: 9, title: 'Host', handle: 99 }, app];
    state.front = state.windows[0];
    await createMcpServer({ ctx, compact: true });
    (await import('../core/screen-binding')).recordShot(state.windows);
    state.front = app;
    const r = await capturedHandlers.get('computer')!({ action: 'click', x: 1, y: 1 });
    expect(text(r)).not.toMatch(/STALE_SCREENSHOT/);
  });
});

describe('mac report fixes', () => {
  beforeEach(() => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
  });
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');

  it('expect passed to a tool that does not check it is reported as ignored — not silently dropped', async () => {
    await createMcpServer({ ctx: fakeCtx(), compact: true });
    const r = await capturedHandlers.get('system')!({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com', expect: [{ type: 'window_title_contains', value: 'x' }] });
    expect(text(r)).toMatch(/ignored an argument it does not accept: expect/);
  });
});

describe('expect is checked on every compound action (live macOS: window focus dropped it)', () => {
  beforeEach(() => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
  });
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');
  const win = { processId: 1, title: 'Notes - Editor', processName: 'editor', bounds: { x: 0, y: 0, width: 10, height: 10 } };
  const ctxWithWindows = () => ({ ...fakeCtx(), platform: { listWindows: vi.fn(async () => [win, { ...win, processId: 2, title: 'secret-doc rk_live_xyz' }]), getActiveWindow: vi.fn(async () => win) } as any });

  it('a failing expect on a tool that does not check it itself → DEVIATION (no longer ignored)', async () => {
    await createMcpServer({ ctx: ctxWithWindows(), compact: true });
    const r = await capturedHandlers.get('system')!({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com', expect: [{ type: 'window_title_contains', value: 'zzz' }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/DEVIATION/);
    expect(text(r)).not.toMatch(/ignored an argument/);
    // the failure detail names only the window in front, never other apps' titles
    expect(text(r)).toMatch(/the window in front is "Notes - Editor"; 1 other window open/);
    expect(text(r)).not.toMatch(/rk_live/);
  });

  it('a passing expect → verified', async () => {
    await createMcpServer({ ctx: ctxWithWindows(), compact: true });
    const r = await capturedHandlers.get('system')!({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com', expect: [{ type: 'window_title_contains', value: 'Notes' }] });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toMatch(/verified 1 check\(s\)/);
  });

  it('a malformed expect is refused before the action runs', async () => {
    await createMcpServer({ ctx: ctxWithWindows(), compact: true });
    const r = await capturedHandlers.get('system')!({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com', expect: 'window title has Notes' });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^expect rejected \(nothing executed\)/);
    expect(text(r)).not.toMatch(/mailto:a@b\.com/);
  });

  it('a failed action keeps its own error — not relabelled DEVIATION', async () => {
    await createMcpServer({ ctx: ctxWithWindows(), compact: true });
    const r = await capturedHandlers.get('system')!({ action: 'build_uri', scheme: '9bad', expect: [{ type: 'window_title_contains', value: 'zzz' }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/scheme must be lowercase/);
    expect(text(r)).not.toMatch(/DEVIATION/);
  });

  it('an ignored argument does not hide the verified verdict from the outcome line', async () => {
    await createMcpServer({ ctx: ctxWithWindows(), compact: true });
    const r = await capturedHandlers.get('system')!({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com', message: 'x', expect: [{ type: 'window_title_contains', value: 'Notes' }] });
    expect(text(r)).toMatch(/ignored an argument/);
    // the verdict ends the text, so the outcome classifier's anchored ` — verified N check(s)` marker still matches
    expect(text(r)).toMatch(/ — verified 1 check\(s\)$/);
  });
});

describe('the user\'s own controls are never a target (owner requirement, live macOS 2026-10-24)', () => {
  beforeEach(() => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
  });
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');

  it('reading the pill\'s tree by its pid is refused before anything runs', async () => {
    const ctx = fakeCtx();
    await createMcpServer({ ctx, compact: true });
    const r = await capturedHandlers.get('accessibility')!({ action: 'read_tree', processId: 4242 });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/pid 4242 is clawdcursor's own on-screen control/);
    expect(text(r)).toMatch(/\[refused · OWN_UI · /);
  });

  // Mac run: stderr showed nothing for calls this guard refused, so the log alone could not tell a refused call from one
  // that ran.
  it('a guard refusal is logged as a refusal', async () => {
    const warn = vi.spyOn(logger, 'warn');
    await createMcpServer({ ctx: fakeCtx(), compact: true });
    await capturedHandlers.get('accessibility')!({ action: 'read_tree', processId: 4242 });
    expect(warn).toHaveBeenCalledWith('safety.refused', expect.objectContaining({ tool: 'accessibility', action: 'read_tree', guard: 'own_ui' }));
    warn.mockRestore();
  });
});

describe('--no-vision: no screenshot reaches the MCP client\'s model', () => {
  beforeEach(async () => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
    (await import('../core/screen-binding')).__resetShotsForTests();
  });
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');
  const ctxWithScreen = (disableVision: boolean): ToolContext => ({
    ...fakeCtx(),
    disableVision,
    desktop: { captureForLLM: vi.fn(async () => ({ buffer: Buffer.from('pixels'), llmWidth: 10, llmHeight: 10, width: 10, height: 10, scaleFactor: 1 })) },
  });
  const latestShot = async () => (await import('../core/screen-binding')).latestShotId();
  const REFUSED = /vision is disabled on this server[\s\S]*\[refused · VISION_DISABLED · .*next: the (?:accessibility tool, action compile_ui|compile_ui tool)/;

  // Every surface a screenshot can be taken from: the compact compound, and the two granular screenshot tools.
  const calls: Array<{ compact: boolean; name: string; args: Record<string, unknown> }> = [
    { compact: true, name: 'computer', args: { action: 'screenshot' } },
    { compact: false, name: 'desktop_screenshot', args: {} },
    { compact: false, name: 'screenshot_full', args: {} },
  ];

  describe.each(calls)('$name $args', ({ compact, name, args }) => {
    it('control: without it, the call returns an image and records the screenshot', async () => {
      await createMcpServer({ ctx: ctxWithScreen(false), compact });
      const r = await capturedHandlers.get(name)!(args);
      expect(r.content.some(c => c.type === 'image')).toBe(true);
      expect(await latestShot()).not.toBeNull();
    });

    it('with it, the image is withheld, the call is refused with a blind next step, and nothing is recorded', async () => {
      await createMcpServer({ ctx: ctxWithScreen(true), compact });
      const r = await capturedHandlers.get(name)!(args);
      expect(r.content.some(c => c.type === 'image')).toBe(false);
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(REFUSED);
      expect(await latestShot()).toBeNull();
    });

    it('control: without it, the same call as a batch step runs and records the screenshot', async () => {
      await createMcpServer({ ctx: ctxWithScreen(false), compact });
      const r = await capturedHandlers.get('batch')!({ steps: [{ name, arguments: args }] });
      expect(r.isError).toBeFalsy();
      expect(await latestShot()).not.toBeNull();
    });

    it('with it, the same call as a batch step is refused and not recorded as seen', async () => {
      await createMcpServer({ ctx: ctxWithScreen(true), compact });
      const r = await capturedHandlers.get('batch')!({ steps: [{ name, arguments: args }] });
      expect(r.isError).toBe(true);
      expect(r.content.some(c => c.type === 'image')).toBe(false);
      // A batch has no outcome line of its own; the step's [blocked] status is the refusal (logged as refused).
      expect(text(r)).toMatch(/halted at step 1 — step 1 .*: vision is disabled on this server[\s\S]*1\. \[blocked\]/);
      expect(await latestShot()).toBeNull();
    });
  });
});

describe('the first screenshot of a session that read nothing is nudged to blind reads (steering 1.5.28)', () => {
  beforeEach(() => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
  });
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');
  const shotCtx = () => ({
    ...fakeCtx(),
    desktop: { captureForLLM: async () => ({ buffer: Buffer.from('x'), llmWidth: 4, llmHeight: 4, width: 4, height: 4, scaleFactor: 1 }) } as any,
    platform: { listWindows: vi.fn(async () => []), getActiveWindow: vi.fn(async () => null), listDisplays: vi.fn(async () => []) } as any,
  });

  it('a screenshot before any text was read says what is cheaper and exact; it points at smart_click for a labelled target', async () => {
    await createMcpServer({ ctx: shotCtx(), compact: true });
    const r = await capturedHandlers.get('computer')!({ action: 'screenshot' });
    expect(text(r)).toMatch(/A screenshot before any text was read\. Cheaper and exact:/);
    expect(text(r)).toMatch(/If the target has a visible label, click it with the accessibility tool, action smart_click, target "<label>" instead of coordinates\./);
  });

  it('a screenshot after a blind read in the same session is not nudged', async () => {
    const ctx = { ...shotCtx(), a11y: { getScreenContext: async () => 'text' } as any };
    await createMcpServer({ ctx, compact: true });
    await capturedHandlers.get('accessibility')!({ action: 'read_tree' });
    const r = await capturedHandlers.get('computer')!({ action: 'screenshot' });
    expect(text(r)).not.toMatch(/before any text was read/);
  });

  // #380: the nudge repeated every 5th screenshot of a long run and changed nothing.
  it('a run of screenshots is nudged once, at the third', async () => {
    const ctx = { ...shotCtx(), a11y: { getScreenContext: async () => 'text' } as any };
    await createMcpServer({ ctx, compact: true });
    await capturedHandlers.get('accessibility')!({ action: 'read_tree' });
    const nudged: number[] = [];
    for (let i = 1; i <= 9; i++) {
      if (/screenshots in a row with no text read/.test(text(await capturedHandlers.get('computer')!({ action: 'screenshot' })))) nudged.push(i);
    }
    expect(nudged).toEqual([3]);
  });

  // #356: after a read that found only an opaque board, "use compile_ui" cannot be followed; how to use screenshots well can.
  it('after a read that reported an opaque area, the screenshot gets the canvas advice, once', async () => {
    const tools = Array.from({ length: 9 }, (_, i) => ({ name: `Tool ${i}`, controlType: 'Button', bounds: { x: i * 40, y: 0, width: 36, height: 36 } }));
    const tree = [{ name: 'Board app', controlType: 'Window', bounds: { x: 0, y: 0, width: 1000, height: 800 } }, ...tools,
      { name: 'Board', controlType: 'Pane', bounds: { x: 0, y: 100, width: 1000, height: 700 } }];
    const base = shotCtx();
    const ctx = { ...base, platform: { ...base.platform, getUiTree: vi.fn(async () => tree), lastTreeTruncated: false } };
    await createMcpServer({ ctx, compact: true });
    expect(text(await capturedHandlers.get('accessibility')!({ action: 'read_tree' }))).toMatch(/→ Opaque area @0,100 1000×700 \(88% of the window\)/);
    const first = text(await capturedHandlers.get('computer')!({ action: 'screenshot' }));
    expect(first).toMatch(/send all remaining strokes in ONE batch \(computer click with path, drag_path\), then ONE computer screenshot_region of only the changed area with max_edge 512/);
    expect(first).not.toMatch(/Cheaper and exact/);
    for (let i = 0; i < 3; i++) expect(text(await capturedHandlers.get('computer')!({ action: 'screenshot' }))).not.toMatch(/\[clawdcursor\]/);
  });

  // #410: a click between two screenshots left the streak at 1 and reset the flag, so the canvas advice came a second time.
  it('the canvas advice is not repeated after a click between two screenshots', async () => {
    const tree = [{ name: 'Board app', controlType: 'Window', bounds: { x: 0, y: 0, width: 1000, height: 800 } },
      ...Array.from({ length: 9 }, (_, i) => ({ name: `Tool ${i}`, controlType: 'Button', bounds: { x: i * 40, y: 0, width: 36, height: 36 } })),
      { name: 'Board', controlType: 'Pane', bounds: { x: 0, y: 100, width: 1000, height: 700 } }];
    const base = shotCtx();
    const ctx = { ...base, platform: { ...base.platform, getUiTree: vi.fn(async () => tree), lastTreeTruncated: false, mouseClick: vi.fn(async () => {}) } };
    await createMcpServer({ ctx, compact: true });
    await capturedHandlers.get('accessibility')!({ action: 'read_tree' });
    const hints = [text(await capturedHandlers.get('computer')!({ action: 'screenshot' }))];
    await capturedHandlers.get('computer')!({ action: 'click', x: 500, y: 400, space: 'screen' });
    hints.push(text(await capturedHandlers.get('computer')!({ action: 'screenshot' })));
    expect(hints.filter(t => /strokes/.test(t))).toHaveLength(1);
  });

  // A missed name says nothing about the window: an agent on a form whose button is "Send", not "Submit", gets no drawing advice.
  it('after a find that missed a name, the screenshot gets no canvas advice', async () => {
    const base = shotCtx();
    const ctx = { ...base, platform: { ...base.platform, findElements: vi.fn(async () => []), getUiTree: vi.fn(async () => []), lastFindScope: [] } };
    await createMcpServer({ ctx, compact: true });
    expect(text(await capturedHandlers.get('accessibility')!({ action: 'find', name: 'Submit' }))).toMatch(/^\(no elements found\)/);
    expect(text(await capturedHandlers.get('computer')!({ action: 'screenshot' }))).not.toMatch(/strokes/);
  });

  // 2026-11-15: copy_all_text never presses select-all + copy (in a browser it did, and was logged as an action): in a
  // browser or not, alone or as a batch step, it is a read.
  it('copy_all_text is logged as a blind read only, alone and as a batch step: it presses no key', async () => {
    let processName = 'msedge';
    const platform = {
      getActiveWindow: vi.fn(async () => ({ processName, title: 'Doc', processId: 1 })),
      keyPress: vi.fn(async () => {}),
      readClipboard: vi.fn(async () => 'mine'), writeClipboard: vi.fn(async () => {}),
      getUiTree: vi.fn(async () => [{ name: 'Total: 42' }]),
    };
    const ctx = { ...fakeCtx(), platform: platform as any, a11y: { invalidateCache() {} } as any };
    const { sessionLog } = await createMcpServer({ ctx, compact: true });
    const r = await capturedHandlers.get('system')!({ action: 'copy_all_text' });
    expect(text(r)).toMatch(/names only/);
    expect(sessionLog.summary).toMatchObject({ blind: 1 });
    await capturedHandlers.get('batch')!({ steps: [{ name: 'system', arguments: { action: 'copy_all_text' } }] });
    processName = 'someapp';
    await capturedHandlers.get('system')!({ action: 'copy_all_text' });
    expect(sessionLog.summary).toMatchObject({ blind: 3 });
    expect(sessionLog.summary.actOther ?? 0).toBe(0);
    expect(platform.keyPress).not.toHaveBeenCalled();
    expect(platform.writeClipboard).not.toHaveBeenCalled();
  });
});

// 2026-11-16 (CAD run: 73 coordinate clicks, ~58 on labelled buttons): after 3 coordinate clicks with none by name, one note, once per session.
describe('coordinate clicks with none by name are nudged to smart_click, once', () => {
  beforeEach(() => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
  });
  const text = (r: McpToolResult) => r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text).join('\n');
  const NUDGE = /3 clicks by coordinates and none by name\./;
  const ctx = () => ({ ...fakeCtx(), platform: { listWindows: vi.fn(async () => []), getActiveWindow: vi.fn(async () => null),
    listDisplays: vi.fn(async () => []), mouseClick: vi.fn(async () => {}), findElements: vi.fn(async () => []), invokeElement: vi.fn(async () => ({ success: true })) } as any });
  const click = (compact = true) => capturedHandlers.get(compact ? 'computer' : 'mouse_click')!(compact ? { action: 'click', x: 5, y: 5, space: 'screen' } : { x: 5, y: 5, space: 'screen' });

  it('fires on the 3rd coordinate click, and not again later in the session', async () => {
    await createMcpServer({ ctx: ctx(), compact: true });
    const seen: boolean[] = [];
    for (let i = 0; i < 7; i++) seen.push(NUDGE.test(text(await click())));
    expect(seen).toEqual([false, false, true, false, false, false, false]);
  });

  it('compact and granular name smart_click in their own names', async () => {
    await createMcpServer({ ctx: ctx(), compact: true });
    for (let i = 0; i < 2; i++) await click();
    const c = text(await click());
    expect(c).toContain('the accessibility tool, action smart_click, target "<label>" presses it with no screenshot');
    // A web page's unnamed field or option: the browser snapshot and its refs, not more coordinate clicks.
    expect(c).toMatch(/on a web page, one with no label: the browser tool, action snapshot, then act with its ref/);
    capturedHandlers.clear();
    await createMcpServer({ ctx: ctx(), compact: false });
    for (let i = 0; i < 2; i++) await click(false);
    const g = text(await click(false));
    expect(g).toContain('the smart_click tool, target "<label>" presses it with no screenshot');
    expect(g).not.toContain('accessibility smart_click');
    expect(g).toMatch(/on a web page, one with no label: (?:the )?cdp_snapshot(?: tool)?, then act with its ref/);
  });

  it('a click by name in between starts the count again; screenshots and other calls do not', async () => {
    await createMcpServer({ ctx: ctx(), compact: true });
    await click(); await click();
    await capturedHandlers.get('accessibility')!({ action: 'invoke', name: 'OK' });   // act-name: the count starts over
    expect(NUDGE.test(text(await click()))).toBe(false);
    await capturedHandlers.get('system')!({ action: 'system_time' });                 // not a name act: no reset
    expect(NUDGE.test(text(await click()))).toBe(false);
    expect(NUDGE.test(text(await click()))).toBe(true);
  });

  it('a scroll at x,y is not a click: it is not counted', async () => {
    const c = ctx();
    c.platform.mouseScroll = vi.fn(async () => {});
    await createMcpServer({ ctx: c, compact: true });
    const scroll = () => capturedHandlers.get('computer')!({ action: 'scroll', x: 5, y: 5, direction: 'down', amount: 1, space: 'screen' });
    await click(); await click();
    for (let i = 0; i < 3; i++) expect(NUDGE.test(text(await scroll()))).toBe(false);
    expect(NUDGE.test(text(await click()))).toBe(true);
  });
});

describe("downloads the agent's browser kept", () => {
  beforeEach(() => {
    capturedHandlers.clear();
    vi.clearAllMocks();
    mockClientCaps.mockReturnValue(undefined);
    mockHasConsent.mockReturnValue(true);
  });

  it('are named once, in a block of their own after the result, which stays exactly as it was', async () => {
    const saved = [path.join('Downloads', 'Hopetoun_falls.jpg')];
    await createMcpServer({ ctx: { ...fakeCtx(), cdp: { takeSavedDownloads: () => saved.splice(0) } }, compact: true });
    const system = capturedHandlers.get('system')!;
    const r = await system({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com' });
    const texts = r.content.filter(c => c.type === 'text').map(c => (c as { text: string }).text);
    expect(texts).toEqual(['mailto:a@b.com', `Downloaded to: "${path.join('Downloads', 'Hopetoun_falls.jpg')}"`]);
    const again = await system({ action: 'build_uri', scheme: 'mailto', path: 'a@b.com' });
    expect(again.content).toHaveLength(1);
  });
});
