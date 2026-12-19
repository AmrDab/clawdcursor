/**
 * CDP ownership + attached-mode tab discipline (root-cause fix 2026-06-11).
 *
 * Incident: the dedicated agent instance and the user's browser shared port
 * 9223 — the driver couldn't tell whose browser it attached to, and in
 * attached mode it drove the user's most-recently-active tab (their playing
 * music tab got navigated away). The contract pinned here:
 *
 *   1. ensureConnected attaches to the agent's own browser first → 'dedicated'.
 *      Its own = the browser running on the agent's profile, proved by what
 *      that browser wrote there; a port number never makes a browser its own.
 *   2. Falls back to the user port (constructor port) → 'attached'.
 *   3. In 'attached' mode, navigate() claims ONE new agent tab and drives it —
 *      the user's tabs are never navigated. Mechanical, not prompt-dependent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── playwright mock ──────────────────────────────────────────────────────────
const state = {
  livePorts: new Set<number>(),
  // Ports where something answers HTTP, but not as Chromium's DevTools (#378).
  otherHttpPorts: new Set<number>(),
  // port -> the /devtools/browser/<id> path the browser there reports
  ids: new Map<number, string>(),
  // every endpoint an attach was attempted on
  attached: [] as string[],
  userPage: null as any,
  newPages: [] as any[],
  cdpCalls: [] as string[],
  // bringToFront / focusWindow, in call order (#277)
  raises: [] as string[],
  focusResult: true as boolean | Error,
  pause: null as null | { message: string },
};

function fakePage(url: string) {
  return {
    _url: url,
    _gotos: [] as string[],
    url() { return this._url; },
    isClosed() { return false; },
    async title() { return 'fake'; },
    _settles: [] as Array<{ state: string; timeout?: number }>,
    settleFails: false,
    async goto(u: string) { this._gotos.push(u); this._url = u; },
    async waitForLoadState(st: string, o?: { timeout?: number }) {
      this._settles.push({ state: st, timeout: o?.timeout });
      if (this.settleFails) throw new Error('Timeout 3000ms exceeded');
    },
    async evaluate() { /* labeling no-op */ },
    async bringToFront() { state.raises.push('bringToFront'); },
  };
}

vi.mock('../core/pause-gate', () => ({ pauseGate: { current: () => state.pause } }));

vi.mock('../platform', () => ({
  getPlatform: async () => ({
    focusWindow: async (q: { processId?: number }) => {
      state.raises.push(`focusWindow:${q.processId}`);
      if (state.focusResult instanceof Error) throw state.focusResult;
      return state.focusResult;
    },
  }),
}));

vi.mock('playwright-core', () => ({
  chromium: {
    connectOverCDP: vi.fn(async (endpoint: string) => {
      const port = Number(new URL(endpoint).port);
      state.attached.push(endpoint);
      if (!state.livePorts.has(port)) throw new Error(`ECONNREFUSED ${port}`);
      return {
        contexts: () => [{
          pages: () => [state.userPage],
          newPage: async () => { const p = fakePage('about:blank'); state.newPages.push(p); return p; },
        }],
        isConnected: () => true,
        newBrowserCDPSession: async () => ({
          send: async (method: string) => {
            state.cdpCalls.push(method);
            return { processInfo: [{ type: 'renderer', id: 77 }, { type: 'browser', id: 4321 }] };
          },
          detach: async () => {},
        }),
      };
    }),
  },
}));

import { CDPDriver, agentBrowserArgs } from '../platform/cdp-driver';
import { DEFAULT_CDP_PORT } from '../platform/browser-config';
import { __setAgentProfileDirForTests } from '../platform/agent-browser-proof';
import { __setControlDirForTests, __setIdleReaderForTests, stopControl } from '../core/control';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// /json/version, as the ports in `state` would answer it: no test touches a real port.
const fetchStub = vi.fn(async (url: string) => {
  const port = Number(new URL(url).port);
  if (state.livePorts.has(port)) return { ok: true, json: async () => ({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}${state.ids.get(port) ?? '/devtools/browser/another-program'}` }) };
  if (state.otherHttpPorts.has(port)) return { ok: true, json: async () => ({}) };
  throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
});

/** The port the agent's own browser used to be looked for on. Nothing is the agent's for listening there. */
const OLD_AGENT_PORT = 9333;
const OWN_ID = '/devtools/browser/7c0e5b1a-2222-4333-8444-555566667777';
let profile = '';
/** The agent's own browser is up: it listens on a port it picked, and its profile says so. */
function agentBrowserUp(port = 41555): number {
  state.livePorts.add(port);
  state.ids.set(port, OWN_ID);
  fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), `${port}\n${OWN_ID}`);
  return port;
}

afterEach(() => {
  vi.unstubAllGlobals(); vi.useRealTimers(); vi.unstubAllEnvs();
  __setAgentProfileDirForTests(null);
  fs.rmSync(profile, { recursive: true, force: true });
});

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
  fetchStub.mockClear();
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-own-'));
  __setAgentProfileDirForTests(profile);
  state.otherHttpPorts.clear();
  state.livePorts.clear();
  state.ids.clear();
  state.attached.length = 0;
  state.userPage = fakePage('https://www.youtube.com/watch?v=music');
  state.newPages.length = 0;
  state.raises.length = 0;
  state.focusResult = true;
  state.pause = null;
});

describe('CDPDriver — the agent\'s own browser is the one it can prove', () => {
  it('ensureConnected prefers the agent\'s own browser → mode "dedicated", on that browser\'s own socket', async () => {
    const port = agentBrowserUp();
    state.livePorts.add(DEFAULT_CDP_PORT);   // user browser also on the wire
    const d = new CDPDriver();
    expect(await d.ensureConnected()).toBe(true);
    expect(d.getConnectionMode()).toBe('dedicated');
    expect(state.attached).toEqual([`ws://127.0.0.1:${port}${OWN_ID}`]);
  });

  it('another program listening on a port is never taken for the agent\'s browser: no attach, no request', async () => {
    state.livePorts.add(OLD_AGENT_PORT);
    const d = new CDPDriver();
    expect(await d.attachOwn()).toBe(false);
    expect(await d.connectOwn()).toBe(false);
    vi.useFakeTimers();
    const ok = d.ensureConnected();           // attach-only: waits on the user's port, then gives up
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await ok).toBe(false);
    expect(d.getConnectionMode()).toBe('unknown');
    expect(state.attached.some(e => e.includes(`:${OLD_AGENT_PORT}`))).toBe(false);
    expect(fetchStub.mock.calls.some(c => String(c[0]).includes(`:${OLD_AGENT_PORT}`))).toBe(false);
  });

  it('a profile file left by a browser that has exited, its port now another program\'s: refused, nothing attached', async () => {
    const port = agentBrowserUp();
    state.ids.set(port, '/devtools/browser/11111111-aaaa-4bbb-8ccc-222222222222');   // what listens there now is not ours
    const d = new CDPDriver();
    expect(await d.attachOwn()).toBe(false);
    expect(d.getConnectionMode()).toBe('unknown');
    expect(state.attached).toEqual([]);
  });

  it('a port the model names is attached as someone else\'s browser, whatever the number', async () => {
    state.livePorts.add(OLD_AGENT_PORT);
    const d = new CDPDriver();
    expect(await d.connect(OLD_AGENT_PORT)).toBe(true);
    expect(d.getConnectionMode()).toBe('attached');
  });

  it('under the test fence no port may be attached; the agent\'s own browser still may', async () => {
    vi.stubEnv('CLAWD_FENCE_PIDS', '1');
    state.livePorts.add(DEFAULT_CDP_PORT);
    const d = new CDPDriver();
    expect(await d.connect()).toBe(false);
    expect(d.getConnectError()).toMatch(/closed to clawdcursor by the test fence/);
    expect(state.attached).toEqual([]);
    agentBrowserUp();
    expect(await d.ensureConnected({ launch: true, exePaths: [process.execPath] })).toBe(true);
    expect(d.getConnectionMode()).toBe('dedicated');
  });

  it('falls back to the user port → mode "attached"', async () => {
    state.livePorts.add(DEFAULT_CDP_PORT);
    const d = new CDPDriver();
    expect(await d.ensureConnected()).toBe(true);
    expect(d.getConnectionMode()).toBe('attached');
  });

  it('attach-only (no launch) with nothing on the wire → false after a bounded wait, saying why (#378)', async () => {
    vi.useFakeTimers();
    const d = new CDPDriver();
    const ok = d.ensureConnected();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await ok).toBe(false);
    expect(d.getConnectionMode()).toBe('unknown');
    expect(d.getConnectError()).toBe(`nothing is listening on port ${DEFAULT_CDP_PORT} (ECONNREFUSED)`);
  });

  it('attach-only waits for a user browser that is still starting, then attaches (#378)', async () => {
    vi.useFakeTimers();
    setTimeout(() => state.livePorts.add(DEFAULT_CDP_PORT), 3000);   // the host started Chrome a moment ago
    const d = new CDPDriver();
    const ok = d.ensureConnected();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await ok).toBe(true);
    expect(d.getConnectionMode()).toBe('attached');
    expect(d.getConnectError()).toBe('');
  });

  it('a port that answers, but not as Chromium DevTools, is named as such (#378)', async () => {
    vi.useFakeTimers();
    state.otherHttpPorts.add(DEFAULT_CDP_PORT);
    const d = new CDPDriver();
    const ok = d.ensureConnected();
    await vi.advanceTimersByTimeAsync(1000);   // something answers: no wait
    expect(await ok).toBe(false);
    expect(d.getConnectError()).toMatch(new RegExp(`port ${DEFAULT_CDP_PORT} answers, but not as a Chromium DevTools endpoint`));
  });

  it('a driver that may launch does not wait on the user port', async () => {
    const d = new CDPDriver();
    expect(await d.ensureConnected({ launch: true, exePaths: [] })).toBe(false);   // real timers: a wait would time out
    expect(d.getConnectError()).toMatch(/no Chrome or Edge executable was found/);
  });
});

describe('CDPDriver — navigate waits for a single-page app to settle (#514)', () => {
  it('waits for network idle after goto, capped at 3 s', async () => {
    state.livePorts.add(DEFAULT_CDP_PORT);
    const d = new CDPDriver();
    await d.ensureConnected();
    await d.navigate('https://spa.example.com/route');
    expect(state.newPages[0]._settles).toEqual([{ state: 'networkidle', timeout: 3000 }]);
  });

  it('a page that never settles does not fail the navigate', async () => {
    state.livePorts.add(DEFAULT_CDP_PORT);
    const d = new CDPDriver();
    await d.ensureConnected();
    const r0 = await d.navigate('https://spa.example.com/first');   // creates the agent tab
    expect(r0.success).toBe(true);
    state.newPages[0].settleFails = true;
    const r = await d.navigate('https://spa.example.com/busy');
    expect(r.success).toBe(true);
    expect(r.value).toBe('https://spa.example.com/busy');
  });

  it('returns the title of the tab it navigated', async () => {
    state.livePorts.add(DEFAULT_CDP_PORT);
    const d = new CDPDriver();
    await d.ensureConnected();
    const r = await d.navigate('https://spa.example.com/route');
    expect(r.title).toBe('fake');
  });
});

describe('CDPDriver — attached mode never navigates the user\'s tab', () => {
  it('navigate() claims a NEW agent tab; the user page is never goto()ed', async () => {
    state.livePorts.add(DEFAULT_CDP_PORT);
    const d = new CDPDriver();
    await d.ensureConnected();
    expect(d.getConnectionMode()).toBe('attached');

    const r = await d.navigate('https://news.ycombinator.com');
    expect(r.success).toBe(true);
    // A new tab was created and navigated…
    expect(state.newPages.length).toBe(1);
    expect(state.newPages[0]._gotos).toEqual(['https://news.ycombinator.com']);
    // …and the user's tab was left exactly where it was.
    expect(state.userPage._gotos).toEqual([]);
    expect(state.userPage.url()).toContain('youtube.com');
  });

  it('subsequent navigations reuse the SAME agent tab (one tab, not tab spam)', async () => {
    state.livePorts.add(DEFAULT_CDP_PORT);
    const d = new CDPDriver();
    await d.ensureConnected();
    await d.navigate('https://example.com/one');
    await d.navigate('https://example.com/two');
    expect(state.newPages.length).toBe(1);
    expect(state.newPages[0]._gotos).toEqual(['https://example.com/one', 'https://example.com/two']);
  });

  it('dedicated mode navigates its own page directly (no extra tab)', async () => {
    agentBrowserUp();
    state.userPage = fakePage('about:blank');   // fresh dedicated instance
    const d = new CDPDriver();
    await d.ensureConnected();
    expect(d.getConnectionMode()).toBe('dedicated');
    await d.navigate('https://example.com');
    expect(state.newPages.length).toBe(0);
    expect(state.userPage._gotos).toEqual(['https://example.com']);
  });
});

describe('navigate raises the browser window; connecting stays quiet (#277)', () => {
  it('connect alone raises nothing', async () => {
    agentBrowserUp();
    const d = new CDPDriver();
    expect(await d.ensureConnected()).toBe(true);
    expect(state.raises).toEqual([]);
  });

  it('navigate selects the tab, then focuses the window of the CONNECTED browser by pid', async () => {
    agentBrowserUp();
    const d = new CDPDriver();
    await d.ensureConnected();
    expect((await d.navigate('https://example.com')).success).toBe(true);
    expect(state.raises).toEqual(['bringToFront', 'focusWindow:4321']);
  });

  it('a pause that came up while the page loaded is never raised over — its reply box has the keyboard', async () => {
    agentBrowserUp();
    const d = new CDPDriver();
    await d.ensureConnected();
    state.pause = { message: 'Sign in' };
    expect((await d.navigate('https://example.com')).success).toBe(true);
    expect(state.raises).toEqual([]);
  });

  describe('only while the user is quiet and has not pressed Stop', () => {
    let ctlDir = '';
    const idleFor = (idleMs: number) => __setIdleReaderForTests(async () => ({ tick: 1_000_000, idleMs }));
    beforeEach(() => {
      ctlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-raise-'));
      __setControlDirForTests(ctlDir);
    });
    afterEach(() => {
      __setIdleReaderForTests(null);
      __setControlDirForTests(null);
      fs.rmSync(ctlDir, { recursive: true, force: true });
    });
    const navigated = async (duringLoad?: () => void) => {
      agentBrowserUp();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const d = new CDPDriver();
        await d.ensureConnected();
        if (duringLoad) state.userPage.goto = async function (this: any, u: string) { this._url = u; duringLoad(); };
        return { r: await d.navigate('https://example.com'), warned: warn.mock.calls.length };
      } finally { warn.mockRestore(); }
    };

    it('the user pressed Stop while the page loaded: nothing is raised, the navigation still succeeds', async () => {
      idleFor(60_000);
      const { r, warned } = await navigated(() => stopControl('test'));
      expect(r.success).toBe(true);
      expect(state.raises).toEqual([]);
      expect(warned).toBe(1);
    });

    it('the user typed within the last 3 s: nothing is raised, the navigation still succeeds', async () => {
      idleFor(500);
      const { r, warned } = await navigated();
      expect(r.success).toBe(true);
      expect(state.raises).toEqual([]);
      expect(warned).toBe(1);
    });

    it('the user has been quiet for 3 s: raised as before', async () => {
      idleFor(3_500);
      const { r, warned } = await navigated();
      expect(r.success).toBe(true);
      expect(state.raises).toEqual(['bringToFront', 'focusWindow:4321']);
      expect(warned).toBe(0);
    });
  });

  it('a failed raise never fails the navigation', async () => {
    agentBrowserUp();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const d = new CDPDriver();
      await d.ensureConnected();
      state.focusResult = false;
      expect((await d.navigate('https://example.com/a')).success).toBe(true);
      state.focusResult = new Error('focus blew up');
      const r = await d.navigate('https://example.com/b');
      expect(r).toMatchObject({ success: true, value: 'https://example.com/b' });
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('agent-owned browser launch flags', () => {
  it('Linux: the agent browser exposes its page to AT-SPI (--force-renderer-accessibility)', () => {
    const args = agentBrowserArgs('/home/u/.clawdcursor/cdp-profile', 'linux');
    expect(args).toContain('--force-renderer-accessibility');
    expect(args).toContain('--remote-debugging-port=0');   // a free port the browser picks
    expect(agentBrowserArgs('p', 'linux', 5555)).toContain('--remote-debugging-port=5555');   // one the server's starter named
    expect(args).toContain('--user-data-dir=/home/u/.clawdcursor/cdp-profile');
    expect(args[args.length - 1]).toBe('about:blank');
  });

  it('macOS: the page is exposed from launch too — Chromium builds it only when asked, and the wake never fired (#234)', () => {
    expect(agentBrowserArgs('/Users/u/.clawdcursor/cdp-profile', 'darwin')).toContain('--force-renderer-accessibility');
  });

  it('Windows: not forced — Chromium turns UIA on when a UIA client asks', () => {
    expect(agentBrowserArgs('p', 'win32')).not.toContain('--force-renderer-accessibility');
  });
});

describe('getBrowserPid (#235)', () => {
  it("reports the browser process's pid from SystemInfo.getProcessInfo, once per connection", async () => {
    agentBrowserUp();
    state.cdpCalls.length = 0;
    const d = new CDPDriver();
    expect(await d.getBrowserPid()).toBeNull();            // not connected yet
    await d.ensureConnected();
    expect(await d.getBrowserPid()).toBe(4321);             // the browser process, not a renderer
    expect(await d.getBrowserPid()).toBe(4321);
    expect(state.cdpCalls).toEqual(['SystemInfo.getProcessInfo']);
  });
});
