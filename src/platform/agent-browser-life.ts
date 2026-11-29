/**
 * The agent's own browser lives as long as the session that opened it.
 *
 * The server that LAUNCHES the agent browser (its own profile on AGENT_CDP_PORT, never the user's) records itself as
 * the owner in ~/.clawdcursor/agent-browser.json and closes the browser when it shuts down. A server that only
 * connected to one owns nothing and closes nothing. A host can kill a server with no shutdown hook, so a later start
 * also closes a browser whose owner is gone (same pid and start time = alive; a reused pid has another start time).
 * The fence that blocks launching blocks closing too.
 */
import * as fs from 'fs';
import * as path from 'path';
import { chromium } from 'playwright';
import { DATA_DIR } from '../paths';
import { fenceCdpOnly } from '../core/fence';
import { isProcessAlive, getProcessStartTime } from '../surface/pidfile';
import { AGENT_CDP_PORT } from './browser-config';

/** Same tolerance as the pid files: process start times are reported with jitter. */
const START_TOLERANCE_MS = 5000;
const CLOSE_MS = 2000;

interface OwnerRecord { ownerPid: number; ownerStarted: number; port: number }

const recordFile = () => path.join(DATA_DIR, 'agent-browser.json');
const ownStart = () => Date.now() - Math.floor(process.uptime() * 1000);

function readRecord(): OwnerRecord | null {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(), 'utf8'));
    return Number.isInteger(r?.ownerPid) && typeof r.ownerStarted === 'number' && Number.isInteger(r.port) ? r : null;
  } catch { return null; }
}

/** Written to a temp file and renamed over, so another process never reads half a file. Best-effort. */
export function recordAgentBrowserOwner(port: number): void {
  const file = recordFile();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const rec: OwnerRecord = { ownerPid: process.pid, ownerStarted: ownStart(), port };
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
 * Owner shutdown: close the browser this process launched, over its own connection, then drop the record.
 * Does nothing when the record does not name this process (another server relaunched since) or the fence is on.
 */
export async function closeOwnedAgentBrowser(browser: { newBrowserCDPSession(): Promise<any> } | null): Promise<void> {
  if (fenceCdpOnly(AGENT_CDP_PORT) !== undefined || readRecord()?.ownerPid !== process.pid) return;
  try {
    const session = browser ? await withinMs(browser.newBrowserCDPSession(), CLOSE_MS) : undefined;
    if (session) await sendClose(session);
  } catch { /* already gone */ }
  forgetRecord();
}

/** Alive = the pid exists and, when its start time can be read, it matches. An unreadable start time counts as alive. */
function ownerAlive(r: OwnerRecord): boolean {
  if (r.ownerPid === process.pid) return true;
  if (!isProcessAlive(r.ownerPid)) return false;
  const started = getProcessStartTime(r.ownerPid);
  return started === null || Math.abs(started - r.ownerStarted) <= START_TOLERANCE_MS;
}

/**
 * Start-up sweep: a record whose owner is gone means the browser outlived its session. Close the browser on the
 * record's port only when it answers as a browser AND its command line shows the agent's own profile; then drop the
 * record. A live owner is left alone. Never throws.
 */
export async function closeStaleAgentBrowser(): Promise<void> {
  try {
    if (fenceCdpOnly(AGENT_CDP_PORT) !== undefined) return;
    const r = readRecord();
    if (!r || ownerAlive(r)) return;
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${r.port}`, { timeout: CLOSE_MS });
      try {
        const session = await browser.newBrowserCDPSession();
        const cmd = await withinMs(session.send('Browser.getBrowserCommandLine' as any) as Promise<{ arguments?: string[] }>, CLOSE_MS);
        const ours = (cmd?.arguments ?? []).some(a => a.startsWith('--user-data-dir=') && /[\\/]\.clawdcursor[\\/]cdp-profile$/.test(a));
        if (ours) await sendClose(session);
      } finally { await browser.close().catch(() => undefined); }
    } catch { /* nothing answers there: nothing to close */ }
    forgetRecord();
  } catch { /* best-effort */ }
}
