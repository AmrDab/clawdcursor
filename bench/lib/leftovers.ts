/**
 * Leftovers: what the isolated daemon's tree still holds when the agent ends, whether its PowerShell bridge stops when
 * idle, and what is still alive after the daemon is stopped the way a host stops it (not with a tree kill).
 * Real users found a bridge that never stopped and an agent browser that outlived the server for days.
 */
import { execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import { POWERSHELL, killTree, sleep } from './proc';

/** One process of the table. `start` is its creation time as the OS reports it: with the pid it names one process. */
export interface ProcRow { pid: number; ppid: number; name: string; mb: number; start: string; cmd: string }

export interface Leftovers {
  /** The daemon's descendants when the agent ended. */
  afterRun: { procs: number; mb: number; names: string[] };
  /** Windows: was the PowerShell bridge still there after the idle wait. Undefined elsewhere. */
  bridgeAfterIdle?: boolean;
  /** "image (pid N)" for each process still alive after the daemon stopped. A row with any fails the gate. */
  survivors: string[];
}

/** How long to wait for the bridge to stop on its own after the run (CLAWD_BRIDGE_IDLE_MS is 5000 in isolatedEnv). */
export const BRIDGE_IDLE_WAIT_MS = 8000;
/** After the stop: how long the daemon's helpers get to follow it out before they count as left behind. */
export const SETTLE_MS = 3000;

const MB = 1024 * 1024;

interface WinRow { pid: number; ppid: number; name: string | null; ws: number | null; start: string | null; cmd: string | null }

/** Windows: the JSON of the Get-CimInstance query. A single process would come out as an object, not a list. */
export function parseWindowsTable(json: string): ProcRow[] {
  const rows: unknown = JSON.parse(json.trim() || '[]');
  return (Array.isArray(rows) ? rows as WinRow[] : [rows as WinRow]).map(r =>
    ({ pid: r.pid, ppid: r.ppid, name: r.name ?? '', mb: Math.round((r.ws ?? 0) / MB), start: r.start ?? '', cmd: r.cmd ?? '' }));
}

const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/;

/** macOS / Linux: `ps -A -o pid=,ppid=,rss=,lstart=,args=`. The image name is the first word of the arguments. */
export function parsePsTable(text: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = PS_LINE.exec(line);
    if (!m) continue;
    rows.push({ pid: +m[1], ppid: +m[2], name: path.basename(m[5].split(' ')[0]), mb: Math.round(+m[3] / 1024), start: m[4].replace(/\s+/g, ' '), cmd: m[5] });
  }
  return rows;
}

const WIN_QUERY = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; '
  + '$r = @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; '
  + 'name = $_.Name; ws = [double]$_.WorkingSetSize; cmd = $_.CommandLine; '
  + 'start = $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") }) } }); '
  + 'ConvertTo-Json -Compress -InputObject $r';

/** The whole process table, in one async query: never execFileSync on the run path (see pidsByCommandLine in proc.ts). */
export function readTable(platform: string = process.platform): Promise<ProcRow[]> {
  return new Promise(resolve => {
    const done = (parse: (s: string) => ProcRow[]) => (err: unknown, stdout: string | Buffer) => {
      try { resolve(err ? [] : parse(String(stdout))); } catch { resolve([]); }
    };
    const opts = { timeout: 30_000, windowsHide: true, cwd: os.tmpdir(), maxBuffer: 64 * MB };
    if (platform === 'win32') execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', WIN_QUERY], opts, done(parseWindowsTable));
    else execFile('ps', ['-A', '-o', 'pid=,ppid=,rss=,lstart=,args='], { ...opts, env: { ...process.env, LC_ALL: 'C' } }, done(parsePsTable));
  });
}

/** Every process below `rootPid`, from the table (the root itself is not in it). */
export function descendants(rows: ProcRow[], rootPid: number): ProcRow[] {
  const found = new Map<number, ProcRow>();
  const queue = [rootPid];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const r of rows) {
      if (r.ppid === parent && r.pid !== rootPid && !found.has(r.pid)) { found.set(r.pid, r); queue.push(r.pid); }
    }
  }
  return [...found.values()];
}

export function snapshotOf(rows: ProcRow[]): Leftovers['afterRun'] {
  return { procs: rows.length, mb: rows.reduce((n, r) => n + r.mb, 0), names: [...new Set(rows.map(r => r.name))].sort() };
}

/** The persistent UIA bridge: a PowerShell running scripts/ps-bridge.ps1. */
export const isBridge = (r: ProcRow): boolean => /^powershell(\.exe)?$/i.test(r.name) && /ps-bridge\.ps1/i.test(r.cmd);

const key = (r: ProcRow) => `${r.pid}@${r.start}`;
const label = (r: ProcRow) => `${r.name} (pid ${r.pid})`;

/**
 * What of `tracked` is still alive in `now`: the same pid AND creation time (a reused pid never counts), plus any
 * process whose command line holds `marker`, the run's temp home (the agent browser's profile lives under it).
 * Never matches on an image name, and never this process.
 */
export function survivorsOf(tracked: ProcRow[], now: ProcRow[], marker: string, selfPid: number = process.pid): ProcRow[] {
  if (marker.length < 12) throw new Error('refusing to match processes on a short marker');
  const was = new Set(tracked.map(key));
  const m = marker.toLowerCase();
  return now.filter(r => r.pid !== selfPid && (was.has(key(r)) || (r.cmd !== '' && r.cmd.toLowerCase().includes(m))));
}

const merge = (tracked: ProcRow[], more: ProcRow[]): ProcRow[] => {
  const seen = new Set(tracked.map(key));
  return [...tracked, ...more.filter(r => !seen.has(key(r)))];
};

/** The gate's message for a row, or null when nothing was left. */
export function leftoverFailure(l: Leftovers | undefined): string | null {
  if (!l || !l.survivors.length) return null;
  const n = l.survivors.length;
  const shown = l.survivors.slice(0, 4).join(', ') + (n > 4 ? `, +${n - 4} more` : '');
  return `left ${n} process${n === 1 ? '' : 'es'} running after the server stopped: ${shown}`;
}

/** Several runs of one row: the worst of each part. */
export function worstLeftovers(all: Array<Leftovers | undefined>): Leftovers | undefined {
  const ls = all.filter((l): l is Leftovers => !!l);
  if (!ls.length) return undefined;
  const most = (f: (l: Leftovers) => number) => ls.reduce((a, b) => f(b) > f(a) ? b : a);
  const bridge = ls.some(l => l.bridgeAfterIdle) ? true : ls.some(l => l.bridgeAfterIdle === false) ? false : undefined;
  return { afterRun: most(l => l.afterRun.procs * 1e6 + l.afterRun.mb).afterRun, survivors: most(l => l.survivors.length).survivors,
    ...(bridge === undefined ? {} : { bridgeAfterIdle: bridge }) };
}

/** One short item for the report. */
export function leftoverLine(l: Leftovers): string {
  const a = l.afterRun;
  const bridge = l.bridgeAfterIdle === undefined ? '' : l.bridgeAfterIdle ? '; the PowerShell bridge was still running after the idle wait' : '; the bridge stopped when idle';
  return `${a.procs} process${a.procs === 1 ? '' : 'es'}, ${a.mb} MB at the end of the run${a.names.length ? ` (${a.names.join(', ')})` : ''}${bridge}; `
    + (l.survivors.length ? `${l.survivors.length} left after the stop (${l.survivors.join(', ')})` : 'none left after the stop');
}

/** The summary figure: survivors over the rows, or '' when no row was measured. */
export function leftoversTotal(rows: Array<{ leftovers?: Leftovers }>): string {
  const ls = rows.map(r => r.leftovers).filter((l): l is Leftovers => !!l);
  return ls.length ? `, left running ${ls.reduce((n, l) => n + l.survivors.length, 0)}` : '';
}

/** The part of IsolatedServer this needs. */
export interface Daemon { pid: number; home: string; stopLikeAHost(): Promise<boolean> }

/**
 * Called right after the agent ends. Snapshots the daemon's tree, waits (Windows) for the bridge to stop when idle, stops
 * the daemon like a host does, lists what survived, then kills exactly those pids and falls back to a tree kill.
 */
export async function measureLeftovers(d: Daemon, platform: string = process.platform, idleWaitMs = BRIDGE_IDLE_WAIT_MS): Promise<Leftovers | undefined> {
  const first = await readTable(platform);
  if (!first.length) return undefined;   // the query failed: nothing is known, so nothing is claimed
  const root = first.find(r => r.pid === d.pid);
  let tracked = [...(root ? [root] : []), ...descendants(first, d.pid)];
  const afterRun = snapshotOf(descendants(first, d.pid));
  let bridgeAfterIdle: boolean | undefined;
  if (platform === 'win32') {
    bridgeAfterIdle = tracked.some(isBridge);
    for (const deadline = Date.now() + idleWaitMs; bridgeAfterIdle && Date.now() < deadline;) {
      await sleep(500);
      const now = descendants(await readTable(platform), d.pid);
      tracked = merge(tracked, now);
      bridgeAfterIdle = now.some(isBridge);
    }
  }
  await d.stopLikeAHost();
  // The pill, the glow and the bridge end on their stdin's EOF, a moment after the daemon: only what is still there after
  // SETTLE_MS is a survivor. A table that cannot be read leaves the answer unknown, never "none left".
  const marker = d.home + path.sep;
  const leftNow = async () => { const t = await readTable(platform); return t.length ? survivorsOf(tracked, t, marker) : null; };
  let left = await leftNow();
  for (const deadline = Date.now() + SETTLE_MS; (left === null || left.length > 0) && Date.now() < deadline;) {
    await sleep(500);
    left = (await leftNow()) ?? left;
  }
  for (const r of left ?? []) { try { process.kill(r.pid, 'SIGKILL'); } catch { /* gone */ } }
  killTree(d.pid);
  if (left === null) return undefined;
  return { afterRun, ...(bridgeAfterIdle === undefined ? {} : { bridgeAfterIdle }), survivors: left.map(label) };
}
