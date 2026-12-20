/**
 * Near-miss argument names (tools/arg-aliases.ts). A drawing in Paint on 2.6.0: a batch step `computer drag_path` sent
 * `points` (and `duration`) for `path`, failed with "missing required field(s): path", and the whole batch had to be sent
 * again. `points` can only mean `path` where `path` is a list of points, so it is read as it: in a single call, in a batch
 * step, compound or granular, and over MCP. An argument the action does not take (`duration`) is reported and does not
 * fail the step, as for any other call.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
vi.mock('../core/banner', () => ({
  controlBanner: { touch: vi.fn(), hold: vi.fn(() => () => {}), pin: vi.fn(), unpin: vi.fn(), isVisible: vi.fn(), overlayPids: vi.fn(() => []) },
}));
vi.mock('../platform/mac-ax', async (orig) => ({ ...(await orig<typeof import('../platform/mac-ax')>()), screenLockedMessage: async () => null }));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer, batchActs } from '../surface/mcp-server';
import { __setControlDirForTests } from '../core/control';
import { getCompactTools, getTool, type ToolContext } from '../tools/registry';
import { executeBatch, getBatchTools } from '../tools/batch';
import { withArgAliases, ARG_ALIASES } from '../tools/arg-aliases';
import { isImagePointerCall } from '../tools/screen-guard';
import { COMPOUND_ROUTE_INDEX } from '../tools/compact-routes';

let dir: string;
beforeAll(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'clawd-arg-aliases-'));
  __setControlDirForTests(dir);   // not stopped, whatever the machine running the tests says
});
afterAll(async () => {
  __setControlDirForTests(null);
  await fs.rm(dir, { recursive: true, force: true });
});

const PTS = [{ x: 10, y: 10 }, { x: 40, y: 20 }, { x: 80, y: 60 }];

function fake() {
  const platform = {
    mouseMove: vi.fn(async () => {}), mouseDown: vi.fn(async () => {}), mouseUp: vi.fn(async () => {}),
    mouseClick: vi.fn(async () => {}), mouseMovePath: vi.fn(async () => {}),
  };
  const ctx = {
    desktop: { getDpiRatio: () => 1 } as any, a11y: { invalidateCache() {} } as any, cdp: {} as any, platform: platform as any,
    getMouseScaleFactor: () => 1, getScreenshotScaleFactor: () => 1, ensureInitialized: async () => {},
  } as ToolContext;
  return { platform, ctx };
}
const computer = () => getCompactTools().find(t => t.name === 'computer')!;
const drew = (p: ReturnType<typeof fake>['platform']) => p.mouseDown.mock.calls.length === 1 && p.mouseUp.mock.calls.length === 1;

describe('withArgAliases', () => {
  it('reads points as path for every tool whose path is a list of points, compound and granular', () => {
    for (const [tool, action] of [['computer', 'drag_path'], ['computer', 'click'], ['computer', 'drag'],
      ['mouse_drag_stepped', undefined], ['mouse_click', undefined], ['mouse_drag', undefined]] as const) {
      expect(withArgAliases(tool, action, { action, points: PTS, space: 'screen' }), `${tool} ${action}`).toEqual({ action, path: PTS, space: 'screen' });
    }
  });

  it('covers every tool that takes a point list: each `path` parameter of type array is one of the above', () => {
    const delegates = new Set(Object.values(COMPOUND_ROUTE_INDEX).flat().map(r => r.delegate));
    const withPointPath = [...delegates].filter(d => getTool(d)?.parameters.path?.type === 'array').sort();
    expect(withPointPath).toEqual(['mouse_click', 'mouse_drag', 'mouse_drag_stepped']);
  });

  it('never where path means something else, or the action has no path', () => {
    const same = (tool: string, action: string | undefined, args: Record<string, unknown>) => expect(withArgAliases(tool, action, args)).toBe(args);
    same('window', 'open_file', { action: 'open_file', points: 'C:/a.txt' });   // a file path (string)
    same('open_file', undefined, { points: 'C:/a.txt' });
    same('computer', 'type', { action: 'type', points: PTS, text: 'x' });
    same('computer', 'no_such_action', { action: 'no_such_action', points: PTS });
    same('no_such_tool', undefined, { points: PTS });
  });

  it('never overrides the real name given in the same call', () => {
    const args = { action: 'drag_path', path: PTS, points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] };
    expect(withArgAliases('computer', 'drag_path', args)).toBe(args);
  });

  it('the list is the one name: nothing is taken that could mean something else', () => {
    expect(ARG_ALIASES.map(a => `${a.alias}->${a.real}`)).toEqual(['points->path']);
  });

  it('the image-space pointer check sees the points once they are read as path', () => {
    const sent = { action: 'drag_path', points: PTS };
    expect(isImagePointerCall('computer', 'drag_path', sent)).toBe(false);   // why the call is read before the guards
    expect(isImagePointerCall('computer', 'drag_path', withArgAliases('computer', 'drag_path', sent))).toBe(true);
  });
});

describe('a single compound call', () => {
  it('computer drag_path with points draws; duration is reported and does not fail it', async () => {
    const { platform, ctx } = fake();
    const r = await computer().handler({ action: 'drag_path', points: PTS, duration: 300, space: 'screen' }, ctx);
    expect(r.isError).toBeFalsy();
    expect(drew(platform)).toBe(true);
    expect(r.text).toMatch(/Stepped-drag through 3 points/);
    expect(r.text).toMatch(/ignored an argument it does not accept: duration/);
    expect(r.text).not.toMatch(/ignored[^\n]*points/);
  });

  it('computer click with points clicks each point', async () => {
    const { platform, ctx } = fake();
    const r = await computer().handler({ action: 'click', points: PTS, interval_ms: 0, space: 'screen' }, ctx);
    expect(r.isError).toBeFalsy();
    expect(platform.mouseClick).toHaveBeenCalledTimes(3);
  });

  it('computer drag with points drags through them', async () => {
    const { platform, ctx } = fake();
    const r = await computer().handler({ action: 'drag', points: PTS, space: 'screen' }, ctx);
    expect(r.isError).toBeFalsy();
    expect(drew(platform)).toBe(true);
  });

  it('path and points together: path is used, points is reported as not accepted', async () => {
    const { platform, ctx } = fake();
    const r = await computer().handler({ action: 'drag_path', path: PTS, points: [{ x: 1, y: 1 }, { x: 2, y: 2 }], space: 'screen' }, ctx);
    expect(r.isError).toBeFalsy();
    expect(drew(platform)).toBe(true);
    expect(r.text).toMatch(/Stepped-drag through 3 points/);
    expect(r.text).toMatch(/ignored an argument it does not accept: points/);
  });

  it('points on an action with no path is still an argument it does not take', async () => {
    const { ctx } = fake();
    const r = await computer().handler({ action: 'wait', points: PTS }, ctx);
    expect(r.isError).toBe(true);
    expect(r.text).toBe('computer wait: missing required field(s): seconds. It does not take: points.');
  });
});

describe('a batch step', () => {
  it('the Paint batch: computer drag_path steps with points and duration all run', async () => {
    const { platform, ctx } = fake();
    const steps = [
      { name: 'computer', arguments: { action: 'drag_path', points: PTS, duration: 200, space: 'screen' } },
      { name: 'computer', arguments: { action: 'drag_path', points: PTS, space: 'screen' } },
    ];
    const r = await executeBatch(steps, ctx);
    expect(r).toMatchObject({ allDone: true, completed: 2 });
    expect(platform.mouseDown).toHaveBeenCalledTimes(2);
    expect(r.steps[0].text).toMatch(/ignored an argument it does not accept: duration/);
  });

  it('a granular step takes points too', async () => {
    const { platform, ctx } = fake();
    const r = await executeBatch([
      { name: 'mouse_drag_stepped', arguments: { points: PTS, space: 'screen' } },
      { name: 'mouse_click', arguments: { points: PTS, interval_ms: 0, space: 'screen' } },
    ], ctx);
    expect(r).toMatchObject({ allDone: true, completed: 2 });
    expect(drew(platform)).toBe(true);
    expect(platform.mouseClick).toHaveBeenCalledTimes(3);
  });

  for (const key of ['input', 'params', 'parameters'] as const) {
    it(`a step's arguments written as \`${key}\` are its arguments`, async () => {
      const { platform, ctx } = fake();
      const r = await getBatchTools()[0].handler({ steps: [{ name: 'computer', [key]: { action: 'drag_path', path: PTS, space: 'screen' } }] }, ctx);
      expect(r.isError).toBeFalsy();
      expect(drew(platform)).toBe(true);
    });
  }

  it('a step that names its tool `tool` runs, and the pill shows for it', async () => {
    const { platform, ctx } = fake();
    const steps = [{ tool: 'computer', input: { action: 'drag_path', points: PTS, space: 'screen' } }];
    expect(batchActs(steps)).toBe(true);
    const r = await getBatchTools()[0].handler({ steps }, ctx);
    expect(r.isError).toBeFalsy();
    expect(drew(platform)).toBe(true);
    expect(r.steps).toEqual([expect.objectContaining({ tool: 'computer', action: 'drag_path', status: 'ok' })]);
  });

  it('`name` and `arguments` win over the near-miss names; a step with neither name is still refused', async () => {
    const { platform, ctx } = fake();
    const r = await getBatchTools()[0].handler({ steps: [
      { name: 'computer', tool: 'no_such_tool', arguments: { action: 'drag_path', path: PTS, space: 'screen' }, input: { action: 'wait' } },
    ] }, ctx);
    expect(r.isError).toBeFalsy();
    expect(drew(platform)).toBe(true);
    const none = await getBatchTools()[0].handler({ steps: [{ arguments: { action: 'wait', seconds: 0 } }] }, ctx);
    expect(none.text).toBe('batch: every step needs a string `name` (the tool to call).');
    // Not an object: not arguments.
    const text = await getBatchTools()[0].handler({ steps: [{ name: 'computer', input: 'hello' }] }, ctx);
    expect(text.text).toMatch(/computer: "action" is required/);
  });
});

describe('over MCP (zod drops or refuses what the schema does not list)', () => {
  async function call(compact: boolean, name: string, args: Record<string, unknown>) {
    const { platform, ctx } = fake();
    const { server } = await createMcpServer({ compact, ctx });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await (server as any).connect(a);
    const client = new Client({ name: 'arg-aliases-test', version: '0' });
    await client.connect(b);
    try {
      const r = await client.callTool({ name, arguments: args });
      return { platform, isError: !!r.isError, text: (r.content as Array<{ text?: string }>).map(c => c.text ?? '').join('\n') };
    } finally { await client.close(); }
  }

  it('compact: computer drag_path with points and duration', async () => {
    const r = await call(true, 'computer', { action: 'drag_path', points: PTS, duration: 300, space: 'screen' });
    expect(r.text).toMatch(/Stepped-drag through 3 points/);
    expect(r.isError).toBe(false);
    expect(drew(r.platform)).toBe(true);
    expect(r.text).toMatch(/ignored an argument it does not accept: duration/);
  });

  it('compact: a batch whose steps use points', async () => {
    const r = await call(true, 'batch', { steps: [{ name: 'computer', arguments: { action: 'drag_path', points: PTS, duration: 300, space: 'screen' } }] });
    expect(r.text).toMatch(/batch: all 1 steps completed/);
    expect(drew(r.platform)).toBe(true);
  });

  it('granular: mouse_drag_stepped with points (its required path), and mouse_click with points', async () => {
    const drag = await call(false, 'mouse_drag_stepped', { points: PTS, space: 'screen' });
    expect(drag.text).toMatch(/Stepped-drag through 3 points/);
    expect(drag.isError).toBe(false);
    const click = await call(false, 'mouse_click', { points: PTS, interval_ms: 0, space: 'screen' });
    expect(click.isError).toBe(false);
    expect(click.platform.mouseClick).toHaveBeenCalledTimes(3);
  });
});
