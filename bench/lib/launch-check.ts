/**
 * The launch check: how many processes stand between an agent host and the clawdcursor server when the plugin manifest
 * starts it, and whether they all end when the host closes the connection. No agent, no model, no window, no tool call.
 * The server is fenced to nothing (an empty pid list), so it refuses every tool even if one were called.
 */
import { type ChildProcess, type SpawnOptions } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isolatedEnv } from './isolated';
import { POWERSHELL, freePort, sleep, system32, tryRun } from './proc';

// What Claude Code starts a stdio server with: the MCP SDK's StdioClientTransport, which runs cross-spawn (no shell). On
// Windows cross-spawn runs a bare `npx` as `cmd.exe /d /s /c "npx ..."`. cross-spawn is a dependency of that SDK.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const crossSpawn = require('cross-spawn') as (cmd: string, args: string[], o: SpawnOptions) => ChildProcess;

export const TOOLS = ['accessibility', 'system', 'window', 'browser', 'computer', 'batch'];
/** More wrappers than this between the host and the server fails: one is the most a launcher needs. */
export const MAX_WRAPPERS = 1;
const CLOSE_WAIT_MS = 10_000;

export interface LaunchSpec { command: string; args: string[] }

/** mcpServers.clawdcursor of <pluginRoot>/.claude-plugin/plugin.json, with ${CLAUDE_PLUGIN_ROOT} expanded. */
export function readManifest(pluginRoot: string): LaunchSpec & { version: string } {
  const file = path.join(pluginRoot, '.claude-plugin', 'plugin.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: string; mcpServers?: Record<string, { command?: string; args?: string[] }> };
  const s = json.mcpServers?.clawdcursor;
  if (!s?.command) throw new Error(`${file} has no mcpServers.clawdcursor.command`);
  const expand = (v: string) => v.split('${CLAUDE_PLUGIN_ROOT}').join(pluginRoot);
  return { command: expand(s.command), args: (s.args ?? []).map(expand), version: json.version ?? '?' };
}

export interface Proc { pid: number; ppid: number; name: string; cmd: string; mb: number; start: string }

/** Windows: the output of TABLE_PS, one tab-separated line per process. */
export function parseWinTable(out: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [pid, ppid, name, ws, start, ...cmd] = line.split('\t');
    if (!/^\d+$/.test(pid ?? '') || !/^\d+$/.test(ppid ?? '')) continue;
    procs.push({ pid: Number(pid), ppid: Number(ppid), name, mb: Number(ws) / 1048576 || 0, start, cmd: cmd.join('\t') });
  }
  return procs;
}

/** macOS / Linux: `ps -axo pid=,ppid=,lstart=,rss=,args=`. */
export function parsePsTable(out: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), start: m[3], mb: Number(m[4]) / 1024, cmd: m[5], name: path.basename(m[5].split(/\s+/)[0]) });
  }
  return procs;
}

const TABLE_PS = 'Get-CimInstance Win32_Process | ForEach-Object { $c = if ($_.CommandLine) { $_.CommandLine -replace \'[\\r\\n\\t]+\', \' \' } else { \'\' }; '
  + 'if ($c.Length -gt 500) { $c = $c.Substring(0, 500) }; $s = if ($_.CreationDate) { $_.CreationDate.Ticks } else { 0 }; '
  + '@($_.ProcessId, $_.ParentProcessId, $_.Name, $_.WorkingSetSize, $s, $c) -join [char]9 }';

/** One async query of the process table. Never execFileSync: a blocked event loop would stall the server's pipes. */
export async function readTable(platform: string = process.platform): Promise<Proc[]> {
  const out = platform === 'win32'
    ? await tryRun(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', TABLE_PS], 60_000)
    : await tryRun('ps', ['-axo', 'pid=,ppid=,lstart=,rss=,args='], 60_000);
  if (out === null) throw new Error('the process table could not be read');
  return platform === 'win32' ? parseWinTable(out) : parsePsTable(out);
}

/** The root and everything below it. */
export function treeOf(table: Proc[], root: number): Proc[] {
  const tree = table.filter(p => p.pid === root);
  for (let i = 0; i < tree.length; i++) tree.push(...table.filter(p => p.ppid === tree[i].pid && !tree.includes(p)));
  return tree;
}

/**
 * From the root down to the node process running the server: the deepest node whose command line has the `mcp`
 * argument, else the deepest node. Every process above it is a wrapper.
 */
export function chainOf(tree: Proc[], root: number): Proc[] {
  const parent = (p: Proc) => tree.find(x => x.pid === p.ppid);
  const depth = (p: Proc): number => { let d = 0; for (let q: Proc | undefined = p; q && q.pid !== root; q = parent(q)) d++; return d; };
  const nodes = tree.filter(p => /^node(\.exe)?$/i.test(p.name)).sort((a, b) => depth(b) - depth(a));
  const server = nodes.find(p => /(^|\s)mcp(\s|$)/.test(p.cmd)) ?? nodes[0] ?? tree[0];
  const chain: Proc[] = [];
  for (let p: Proc | undefined = server; p; p = p.pid === root ? undefined : parent(p)) chain.unshift(p);
  return chain;
}

/** The tracked processes still in the table: same pid AND same creation time, so a reused pid never counts. */
export const survivors = (tracked: Proc[], table: Proc[]): Proc[] =>
  tracked.filter(t => table.some(p => p.pid === t.pid && p.start === t.start));

export interface LaunchResult {
  tools: string[]; chain: Proc[]; treeSize: number; treeMb: number;
  survivors: Proc[]; error?: string; stderr: string;
}

/** Initialize, then tools/list, over newline-delimited JSON on the child's stdio. */
function handshake(child: ChildProcess, timeoutMs: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`no tools/list answer within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    const send = (m: object) => child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`the process exited with code ${code} before it answered`)); });
    child.stdout?.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        let msg: { id?: number; result?: { tools?: Array<{ name: string }> } };
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/list' });
        } else if (msg.id === 2) { clearTimeout(timer); resolve((msg.result?.tools ?? []).map(t => t.name)); }
      }
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'clawdcursor-bench-launch-check', version: '1' } } });
  });
}

/**
 * Start `spec` as a host starts a stdio MCP server, list its tools, read the process tree, close stdin as a host does
 * when its session ends, and see what is left after `closeWaitMs`. Whatever is left is then killed: by pid and creation
 * time of what this call started, never by name.
 */
export async function runLaunch(spec: LaunchSpec, o: { home: string; closeWaitMs?: number; handshakeMs?: number }): Promise<LaunchResult> {
  const sessionDir = path.join(o.home, 'sessions');
  const consent = path.join(o.home, '.clawdcursor', 'consent');
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(consent), { recursive: true, mode: 0o700 });
  fs.writeFileSync(consent, JSON.stringify({ accepted: true, timestamp: new Date().toISOString(), platform: process.platform, source: 'bench:launch-check' }));
  const env = isolatedEnv(process.env, { home: o.home, sessionDir, cdpPort: await freePort(), fencePids: [] });
  const child = crossSpawn(spec.command, spec.args, { env, cwd: o.home, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString('utf8')).slice(-2000); });
  child.on('error', () => { /* the handshake reports it */ });
  const r: LaunchResult = { tools: [], chain: [], treeSize: 0, treeMb: 0, survivors: [], stderr };
  let tracked: Proc[] = [];
  try {
    if (!child.pid) throw new Error('the process did not start');
    try { r.tools = await handshake(child, o.handshakeMs ?? 90_000); } catch (e) { r.error = (e as Error).message; }
    const tree = treeOf(await readTable(), child.pid);
    tracked = tree;
    r.chain = chainOf(tree, child.pid);
    r.treeSize = tree.length;
    r.treeMb = tree.reduce((s, p) => s + p.mb, 0);
    // What started after the snapshot (a helper) is still ours: read the tree again just before the close.
    tracked = [...tree, ...treeOf(await readTable(), child.pid).filter(p => !tree.some(t => t.pid === p.pid && t.start === p.start))];
    child.stdin?.end();
    const deadline = Date.now() + (o.closeWaitMs ?? CLOSE_WAIT_MS);
    for (;;) {
      r.survivors = survivors(tracked, await readTable());
      if (!r.survivors.length || Date.now() >= deadline) break;
      await sleep(500);
    }
  } finally {
    r.stderr = stderr;
    // Verify again right before killing: the creation time must still match.
    let left = tracked;
    try { left = survivors(tracked, await readTable()); } catch { /* kill what we know */ }
    for (const p of left) {
      try {
        if (process.platform === 'win32') await tryRun(system32('taskkill.exe'), ['/PID', String(p.pid), '/F']);
        else process.kill(p.pid, 'SIGKILL');
      } catch { /* gone */ }
    }
    if (!tracked.length) try { child.kill(); } catch { /* gone */ }
  }
  return r;
}

const chainText = (c: Proc[]) => c.map(p => p.name).join(' -> ');

/** The FAIL lines, none when the launch is sound. */
export function verdict(r: LaunchResult): string[] {
  const fails: string[] = [];
  if (r.error) fails.push(`the server did not answer: ${r.error}${r.stderr ? `\n${r.stderr.trim()}` : ''}`);
  else {
    const missing = TOOLS.filter(t => !r.tools.includes(t));
    if (missing.length) fails.push(`tools/list is missing ${missing.join(', ')}`);
  }
  const wrappers = r.chain.length - 1;
  if (wrappers > MAX_WRAPPERS) {
    fails.push(`${wrappers} wrapper processes stand between the host and the server (${chainText(r.chain)}); at most ${MAX_WRAPPERS} is allowed. `
      + 'A launcher with no matching installed copy falls back to npx.');
  }
  if (r.survivors.length) fails.push(`${r.survivors.length} process(es) survived the close and were killed: ${r.survivors.map(p => `${p.name} ${p.pid}`).join(', ')}`);
  return fails;
}

/** `--launch-check`: prints the command, the chain and the verdict; true when nothing failed. */
export async function launchCheck(o: { pluginRoot: string }, log: (s: string) => void = console.log): Promise<boolean> {
  const spec = readManifest(o.pluginRoot);
  log(`launch-check: ${[spec.command, ...spec.args].join(' ')}`);
  log(`  plugin ${spec.version}, ${process.platform}, node ${process.version}; fenced to no process, temp home, no tool is called`);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-launch-'));
  let r: LaunchResult;
  try { r = await runLaunch(spec, { home }); }
  finally { try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* a temp dir */ } }
  log(`  chain (host to server): ${chainText(r.chain)}`);
  for (const p of r.chain) log(`    ${p.name} pid ${p.pid}`);
  log(`  ${r.chain.length - 1} wrapper process(es), ${r.treeSize} in the tree, ${Math.round(r.treeMb)} MB`);
  if (!r.error) log(`${TOOLS.every(t => r.tools.includes(t)) ? 'PASS' : 'FAIL'} tools/list: ${r.tools.join(', ')}`);
  log(`${r.chain.length - 1 > MAX_WRAPPERS ? 'FAIL' : 'PASS'} wrappers: ${r.chain.length - 1} (at most ${MAX_WRAPPERS})`);
  log(`${r.survivors.length ? 'FAIL' : 'PASS'} exit after close: ${r.survivors.length} of ${r.treeSize} survived ${CLOSE_WAIT_MS / 1000} s`);
  const fails = verdict(r);
  log(fails.length ? `launch-check: FAIL\n${fails.map(f => `  - ${f}`).join('\n')}` : 'launch-check: PASS');
  return fails.length === 0;
}
