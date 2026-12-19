/**
 * The agent's own browser lives as long as the session that opened it.
 *
 * The server that LAUNCHES the agent browser (its own profile, on a port the browser picks; never the user's) records
 * itself as the owner in ~/.clawdcursor/agent-browser.json and closes the browser when it shuts down. A server that only
 * connected to one owns nothing and closes nothing. A host can kill a server with no shutdown hook, so a later start
 * also closes a browser whose owner is gone (same pid and start time = alive; a reused pid has another start time).
 * The fence that blocks launching blocks closing too.
 * A close is only ever sent to a browser proved to be the agent's own (agent-browser-proof.ts): the port in the record
 * is where the browser was, not proof of what listens there now.
 */
import * as fs from 'fs';
import * as path from 'path';
import { DATA_DIR } from '../paths';
import { fenceActive } from '../core/fence';
import { isProcessAlive, getProcessStartTime } from '../surface/pidfile';
import { NAMED_AGENT_CDP_PORT } from './browser-config';
import { proveAgentBrowser } from './agent-browser-proof';

/** Same tolerance as the pid files: process start times are reported with jitter. */
const START_TOLERANCE_MS = 5000;
const CLOSE_MS = 2000;

/** browserPid / browserStarted: the browser process we spawned (start = spawn time, inside the tolerance of its real one). */
interface OwnerRecord { ownerPid: number; ownerStarted: number; port: number; browserPid?: number; browserStarted?: number }

const recordFile = () => path.join(DATA_DIR, 'agent-browser.json');
const ownStart = () => Date.now() - Math.floor(process.uptime() * 1000);

function readRecord(): OwnerRecord | null {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(), 'utf8'));
    return Number.isInteger(r?.ownerPid) && typeof r.ownerStarted === 'number' && Number.isInteger(r.port) ? r : null;
  } catch { return null; }
}

/**
 * Written to a temp file and renamed over, so another process never reads half a file. Best-effort.
 * `port`: the port the browser really took (0 when it never came up). `started`: when it was spawned.
 */
export function recordAgentBrowserOwner(port: number, browserPid?: number, started: number = Date.now()): void {
  const file = recordFile();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const rec: OwnerRecord = { ownerPid: process.pid, ownerStarted: ownStart(), port, browserPid, browserStarted: started };
    fs.writeFileSync(tmp, JSON.stringify(rec));
    fs.renameSync(tmp, file);
  } catch { fs.rmSync(tmp, { force: true }); }
}

function forgetRecord(): void {
  try { fs.rmSync(recordFile(), { force: true }); } catch { /* best-effort */ }
}

const withinMs = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>(r => { setTimeout(() => r(undefined), ms).unref(); })]);

/** Browser.close over an open CDP session, bounded. Closing drops the socket, so an answer may never come. */
async function sendClose(session: { send(m: string): Promise<unknown> }): Promise<void> {
  await withinMs(session.send('Browser.close').catch(() => undefined), CLOSE_MS);
}

/**
 * Owner shutdown: close the browser this process launched, then drop the record. `browser` is the live connection, to be
 * passed ONLY while it is the agent browser's own; with null this connects fresh to the record's port, so a driver that
 * has since attached to another app (or the user's browser) never receives the close.
 * Does nothing when the record does not name this process (another server relaunched since) or the fence is on.
 */
export async function closeOwnedAgentBrowser(browser: { newBrowserCDPSession(): Promise<any> } | null): Promise<void> {
  const r = readRecord();
  if (fenceActive() || r?.ownerPid !== process.pid) return;
  // One bound for the whole close (connecting, opening the session and sending), not one per step.
  await withinMs((async () => {
    let own: { close(): Promise<void> } | undefined;
    try {
      let target = browser;
      if (!target) {
        const endpoint = await recordedEndpoint(r);
        if (!endpoint) return;
        const { chromium } = await import('playwright-core');   // lazy: not loaded by a server that never closes a browser
        const fresh = await chromium.connectOverCDP(endpoint, { timeout: CLOSE_MS });
        own = fresh; target = fresh;
      }
      await sendClose(await target.newBrowserCDPSession());
    } catch { /* already gone */ }
    finally { await own?.close().catch(() => undefined); }
  })(), CLOSE_MS);
  forgetRecord();
}

/** True when `pid` exists and its start time matches `expected` within the tolerance. */
function sameProcess(pid: number, expected: number): boolean {
  if (!isProcessAlive(pid)) return false;
  const started = getProcessStartTime(pid);
  return started !== null && Math.abs(started - expected) <= START_TOLERANCE_MS;
}

/**
 * Where the browser a record names is reached to be closed; null when it is not ours to close. It must be the browser
 * we spawned, still running (pid + start time), AND be proved the agent's own: whatever else listens on the recorded
 * port now is never sent the close. With a port named by whoever started the server, that port is the agent's browser.
 */
async function recordedEndpoint(r: OwnerRecord): Promise<string | null> {
  if (r.browserPid === undefined || r.browserStarted === undefined || !sameProcess(r.browserPid, r.browserStarted)) return null;
  if (NAMED_AGENT_CDP_PORT !== undefined) return r.port === NAMED_AGENT_CDP_PORT ? `http://127.0.0.1:${r.port}` : null;
  return (await proveAgentBrowser(undefined, CLOSE_MS))?.wsUrl ?? null;
}

function ownerAlive(r: OwnerRecord): boolean {
  if (r.ownerPid === process.pid) return true;
  if (!isProcessAlive(r.ownerPid)) return false;
  // An alive pid whose start time cannot be read counts as alive: leaking one browser is better than closing a live session's.
  const started = getProcessStartTime(r.ownerPid);
  return started === null || Math.abs(started - r.ownerStarted) <= START_TOLERANCE_MS;
}

/**
 * Start-up sweep: a record whose owner is gone means the browser outlived its session. Close it only when the browser
 * process we recorded (pid and start time) is still that very process and the browser is proved the agent's own: then
 * Browser.close on its own endpoint. A gone or reused browser pid is not ours to close. The record is dropped either way. A live
 * owner is left alone. Never throws.
 */
export async function closeStaleAgentBrowser(): Promise<void> {
  try {
    if (fenceActive()) return;
    const r = readRecord();
    if (!r || ownerAlive(r)) return;
    const endpoint = await recordedEndpoint(r);
    if (endpoint) {
      try {
        const { chromium } = await import('playwright-core');
        const browser = await chromium.connectOverCDP(endpoint, { timeout: CLOSE_MS });
        try { await sendClose(await browser.newBrowserCDPSession()); }
        finally { await browser.close().catch(() => undefined); }
      } catch { /* nothing answers there: nothing to close */ }
    }
    forgetRecord();
  } catch { /* best-effort */ }
}
