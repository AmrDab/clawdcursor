/**
 * The agent's own browser closes when the session that opened it ends.
 *   - The server that LAUNCHES it records itself as owner (agent-browser.json) and closes it on shutdown.
 *   - A server that only CONNECTED to it owns nothing and sends nothing.
 *   - A start finds a record whose owner is gone (dead pid, or a pid reused with another start time) and closes it;
 *     a live owner is left alone.
 *   - After the owner closed it, another server's next browser call launches a fresh one.
 * No real browser, process or user data dir: playwright, spawn and pid checks are doubles; HOME is a temp dir.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => {
  // Set before any import: os.homedir() (the data dir, the agent profile) is a throwaway folder.
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-abl-'));
  process.env.HOME = home; process.env.USERPROFILE = home;
  return {
    home,
    livePorts: new Set<number>(),
    sent: [] as string[],            // CDP methods sent, in order
    spawned: 0,
    alive: new Set<number>(),
    startOf: new Map<number, number>(),
    gen: new Map<number, number>(),   // port -> browser generation; Browser.close bumps it
  };
});

vi.mock('child_process', async (orig) => ({
  ...(await orig<typeof import('child_process')>()),
  spawn: vi.fn(() => { h.spawned++; h.livePorts.add(9333); return { pid: 5150, unref() {} }; }),
}));
vi.mock('../surface/pidfile', () => ({
  isProcessAlive: (pid: number) => h.alive.has(pid),
  getProcessStartTime: (pid: number) => h.startOf.get(pid) ?? null,
}));
vi.mock('../platform', () => ({ getPlatform: async () => ({ focusWindow: async () => true }) }));
vi.mock('../core/pause-gate', () => ({ pauseGate: { current: () => null } }));
vi.mock('playwright-core', () => ({
  chromium: {
    connectOverCDP: vi.fn(async (endpoint: string) => {
      const port = Number(new URL(endpoint).port);
      if (!h.livePorts.has(port)) throw new Error(`ECONNREFUSED ${port}`);
      const born = h.gen.get(port) ?? 0;
      const gone = () => (h.gen.get(port) ?? 0) !== born;
      const page = { url: () => 'about:blank', isClosed: gone, title: async () => { if (gone()) throw new Error('Target closed'); return 'x'; }, evaluate: async () => {} };
      return {
        contexts: () => [{ pages: () => [page], on() {}, newPage: async () => page }],
        isConnected: () => !gone(),
        close: async () => {},
        newBrowserCDPSession: async () => ({
          send: async (m: string) => {
            h.sent.push(m);
            if (m === 'Browser.close') { h.gen.set(port, born + 1); h.livePorts.delete(port); }
            return {};
          },
          detach: async () => {},
        }),
      };
    }),
  },
}));

import * as fs from 'fs';
import * as path from 'path';
import { CDPDriver } from '../platform/cdp-driver';
import { closeStaleAgentBrowser } from '../platform/agent-browser-life';
import { AGENT_CDP_PORT } from '../platform/browser-config';
import { DATA_DIR } from '../paths';

const record = path.join(DATA_DIR, 'agent-browser.json');
const readRec = () => JSON.parse(fs.readFileSync(record, 'utf8'));
const launchOpts = { launch: true, exePaths: [process.execPath] };

beforeEach(() => {
  h.livePorts.clear(); h.sent.length = 0; h.spawned = 0; h.alive.clear(); h.startOf.clear(); h.gen.clear();
  fs.rmSync(record, { force: true });
  vi.stubGlobal('fetch', async (url: string) => {
    if (h.livePorts.has(Number(new URL(url).port))) return { ok: true, json: async () => ({}) };
    throw new TypeError('fetch failed');
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('agent browser lifetime', () => {
  it('the launch path writes the owner record; connecting to a running one does not', async () => {
    const launcher = new CDPDriver();
    expect(await launcher.ensureConnected(launchOpts)).toBe(true);
    expect(h.spawned).toBe(1);
    expect(readRec()).toMatchObject({ ownerPid: process.pid, port: AGENT_CDP_PORT });
    expect(typeof readRec().ownerStarted).toBe('number');

    fs.rmSync(record);
    const joiner = new CDPDriver();
    expect(await joiner.ensureConnected(launchOpts)).toBe(true);   // the port answers: nothing spawned
    expect(h.spawned).toBe(1);
    expect(fs.existsSync(record)).toBe(false);
  });

  it('owner shutdown sends Browser.close and deletes the record', async () => {
    const d = new CDPDriver();
    await d.ensureConnected(launchOpts);
    await d.closeAgentBrowser();
    expect(h.sent).toContain('Browser.close');
    expect(fs.existsSync(record)).toBe(false);
    expect(h.livePorts.has(AGENT_CDP_PORT)).toBe(false);
  });

  it('shutdown while the driver is attached elsewhere sends nothing there; the close goes to the recorded agent port', async () => {
    const d = new CDPDriver();
    await d.ensureConnected(launchOpts);                // launched: the record names this process
    const foreign: string[] = [];
    (d as any).browser = { newBrowserCDPSession: async () => ({ send: async (m: string) => { foreign.push(m); return {}; } }) };
    (d as any).connectionMode = 'attached';             // browser connect port:N, or a fall-back to the user's own port
    h.alive.add(5150); h.startOf.set(5150, Date.now());   // the browser we spawned is still running
    await d.closeAgentBrowser();
    expect(foreign).toEqual([]);
    expect(h.sent).toContain('Browser.close');
    expect(h.livePorts.has(AGENT_CDP_PORT)).toBe(false);   // the real agent browser is closed
    expect(fs.existsSync(record)).toBe(false);
  });

  it('shutdown while attached elsewhere, with the spawned browser gone, connects to nothing on the recorded port', async () => {
    const d = new CDPDriver();
    await d.ensureConnected(launchOpts);
    (d as any).browser = null;
    (d as any).connectionMode = 'attached';
    const { chromium } = await import('playwright-core');
    const calls = (chromium.connectOverCDP as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    await d.closeAgentBrowser();                         // pid 5150 is not alive: whatever listens on the port is not ours
    expect((chromium.connectOverCDP as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(calls);
    expect(h.sent).not.toContain('Browser.close');
    expect(fs.existsSync(record)).toBe(false);
  });

  it('a server that only connected sends nothing on shutdown', async () => {
    h.livePorts.add(AGENT_CDP_PORT);
    const d = new CDPDriver();
    await d.ensureConnected(launchOpts);
    await d.closeAgentBrowser();
    expect(h.sent).not.toContain('Browser.close');
    expect(h.livePorts.has(AGENT_CDP_PORT)).toBe(true);
  });

  it('an owner whose record another server has since replaced closes nothing', async () => {
    const d = new CDPDriver();
    await d.ensureConnected(launchOpts);
    fs.writeFileSync(record, JSON.stringify({ ownerPid: process.pid + 1, ownerStarted: Date.now(), port: AGENT_CDP_PORT }));
    await d.closeAgentBrowser();
    expect(h.sent).not.toContain('Browser.close');
    expect(fs.existsSync(record)).toBe(true);
  });

  describe('start-up sweep', () => {
    const seed = (ownerPid: number, ownerStarted: number) => {
      h.livePorts.add(AGENT_CDP_PORT);
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(record, JSON.stringify({ ownerPid, ownerStarted, port: AGENT_CDP_PORT, browserPid: 7007, browserStarted: 5000 }));
    };
    const browserAlive = (started: number) => { h.alive.add(7007); h.startOf.set(7007, started); };

    it('a dead owner and the browser pid alive with its recorded start time: the browser is closed, the record deleted', async () => {
      seed(424242, 1000); browserAlive(6000);
      await closeStaleAgentBrowser();
      expect(h.sent).toContain('Browser.close');
      expect(fs.existsSync(record)).toBe(false);
    });

    it('a live owner (same pid, same start time) is left alone', async () => {
      seed(424242, 1000);
      h.alive.add(424242); h.startOf.set(424242, 1500);
      await closeStaleAgentBrowser();
      expect(h.sent).not.toContain('Browser.close');
      expect(fs.existsSync(record)).toBe(true);
    });

    it('an owner pid reused with a different start time counts as dead', async () => {
      seed(424242, 1000); browserAlive(5000);
      h.alive.add(424242); h.startOf.set(424242, 1000 + 60_000);
      await closeStaleAgentBrowser();
      expect(h.sent).toContain('Browser.close');
      expect(fs.existsSync(record)).toBe(false);
    });

    it('a browser pid that is dead is not closed; the record is deleted', async () => {
      seed(424242, 1000);
      await closeStaleAgentBrowser();
      expect(h.sent).not.toContain('Browser.close');
      expect(fs.existsSync(record)).toBe(false);
    });

    it('a browser pid reused with a different start time is not closed; the record is deleted', async () => {
      seed(424242, 1000); browserAlive(5000 + 60_000);
      await closeStaleAgentBrowser();
      expect(h.sent).not.toContain('Browser.close');
      expect(fs.existsSync(record)).toBe(false);
    });

    it('the test fence blocks closing as it blocks launching', async () => {
      seed(424242, 1000);
      vi.stubEnv('CLAWD_FENCE_PIDS', '1');
      try { await closeStaleAgentBrowser(); } finally { vi.unstubAllEnvs(); }
      expect(h.sent).toEqual([]);
      expect(fs.existsSync(record)).toBe(true);
    });
  });

  it('after the owner closed the browser, another server\'s next call launches a fresh one', async () => {
    const owner = new CDPDriver();
    await owner.ensureConnected(launchOpts);
    const other = new CDPDriver();
    await other.ensureConnected(launchOpts);            // joined: no spawn
    expect(h.spawned).toBe(1);
    await owner.closeAgentBrowser();                    // the owner's session ends
    expect(await other.isConnected()).toBe(false);      // its page is gone
    expect(await other.ensureConnected(launchOpts)).toBe(true);
    expect(h.spawned).toBe(2);                          // relaunched
    expect(readRec().ownerPid).toBe(process.pid);
  });

  it('the launch record names the browser process we spawned', async () => {
    await new CDPDriver().ensureConnected(launchOpts);
    expect(readRec()).toMatchObject({ browserPid: 5150 });
    expect(typeof readRec().browserStarted).toBe('number');
  });
});
