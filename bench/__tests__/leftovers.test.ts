import { describe, it, expect } from 'vitest';
import { descendants, isBridge, leftoverFailure, leftoverLine, parsePsTable, parseWindowsTable, snapshotOf, survivorsOf, worstLeftovers,
  type Leftovers, type ProcRow } from '../lib/leftovers';
import { aggregate, buildReport, renderMarkdown, score, DONE_MARK, type RunRecord } from '../lib/scorer';
import type { TaskSpec } from '../lib/types';

const row = (pid: number, ppid: number, name: string, extra: Partial<ProcRow> = {}): ProcRow => ({ pid, ppid, name, mb: 10, start: `t${pid}`, cmd: '', ...extra });
const HOME = 'C:\\Temp\\clawdcursor-bench-run-ab12\\home-3';

describe('process tables', () => {
  it('parses the Windows query: a list, one object, names, memory and creation time', () => {
    const one = '{"pid":7,"ppid":4,"name":"node.exe","ws":104857600,"cmd":"node x.js","start":"2026-11-29T10:00:00.0000000Z"}';
    expect(parseWindowsTable(one)).toEqual([{ pid: 7, ppid: 4, name: 'node.exe', mb: 100, start: '2026-11-29T10:00:00.0000000Z', cmd: 'node x.js' }]);
    expect(parseWindowsTable(`[${one},{"pid":1,"ppid":0,"name":"System","ws":null,"cmd":null,"start":null}]`)).toHaveLength(2);
    expect(parseWindowsTable(`[${one},{"pid":1,"ppid":0,"name":"System","ws":null,"cmd":null,"start":null}]`)[1]).toMatchObject({ mb: 0, cmd: '', start: '' });
    expect(parseWindowsTable('')).toEqual([]);
  });

  it('parses ps output: pid, parent, rss in MB, the 5-word start time, the image name', () => {
    const text = ['    1     0   2048 Sat Nov 29 10:00:00 2026 /sbin/launchd', '  412   1 307200 Sat Nov  9 09:01:02 2026 /usr/bin/node /x/cli.js agent --port 5',
      'not a line'].join('\n');
    expect(parsePsTable(text)).toEqual([
      { pid: 1, ppid: 0, name: 'launchd', mb: 2, start: 'Sat Nov 29 10:00:00 2026', cmd: '/sbin/launchd' },
      { pid: 412, ppid: 1, name: 'node', mb: 300, start: 'Sat Nov 9 09:01:02 2026', cmd: '/usr/bin/node /x/cli.js agent --port 5' },
    ]);
  });
});

describe('descendants and the snapshot', () => {
  const table = [row(1, 0, 'init'), row(10, 1, 'node.exe'), row(11, 10, 'powershell.exe'), row(12, 10, 'msedge.exe'), row(13, 12, 'msedge.exe'),
    row(99, 1, 'other.exe'), row(10, 10, 'loop')];

  it('walks the tree below the root, not the root, not siblings, and ends on a cycle', () => {
    expect(descendants(table, 10).map(r => r.pid).sort()).toEqual([11, 12, 13]);
    expect(descendants(table, 99)).toEqual([]);
  });

  it('counts, sums memory and lists the image names once', () => {
    expect(snapshotOf(descendants(table, 10))).toEqual({ procs: 3, mb: 30, names: ['msedge.exe', 'powershell.exe'] });
  });

  it('finds the bridge by image and script, not by image alone', () => {
    expect(isBridge(row(1, 0, 'powershell.exe', { cmd: 'powershell -File C:\\x\\scripts\\ps-bridge.ps1' }))).toBe(true);
    expect(isBridge(row(2, 0, 'powershell.exe', { cmd: 'powershell -Command Get-Date' }))).toBe(false);
    expect(isBridge(row(3, 0, 'node.exe', { cmd: 'node ps-bridge.ps1' }))).toBe(false);
  });
});

describe('survivors', () => {
  const tracked = [row(10, 1, 'node.exe'), row(12, 10, 'msedge.exe')];

  it('counts a tracked process only with the same pid AND start time', () => {
    const now = [row(12, 1, 'msedge.exe'), row(10, 1, 'chrome.exe', { start: 'later' })];   // 10: the pid was reused
    expect(survivorsOf(tracked, now, HOME + '\\').map(r => r.pid)).toEqual([12]);
  });

  it('counts a process whose command line holds the run\'s home, in any letter case, and nothing else of the same image', () => {
    const now = [row(50, 1, 'msedge.exe', { cmd: `msedge --user-data-dir=${HOME.toUpperCase()}\\.clawdcursor\\cdp-profile` }),
      row(51, 1, 'msedge.exe', { cmd: 'msedge --user-data-dir=C:\\Users\\owner\\profile' }),
      row(52, 1, 'msedge.exe', { cmd: `msedge ${HOME}0\\x` }), row(53, 1, 'msedge.exe')];
    expect(survivorsOf([], now, HOME + '\\').map(r => r.pid)).toEqual([50]);   // home-30 is not home-3
  });

  it('never counts this process and refuses a short marker', () => {
    expect(survivorsOf([], [row(5, 1, 'node.exe', { cmd: HOME + '\\x' })], HOME + '\\', 5)).toEqual([]);
    expect(() => survivorsOf([], [], 'C:\\t\\')).toThrow(/short marker/);
  });
});

const L = (extra: Partial<Leftovers> = {}): Leftovers => ({ afterRun: { procs: 4, mb: 312, names: ['msedge.exe', 'powershell.exe'] }, bridgeAfterIdle: false, survivors: [], ...extra });

describe('the gate and the report', () => {
  const task: TaskSpec = { id: 'web-sample', archetype: 'web-form', os: ['windows'], mechanisms: ['M1'], guards: 'a sample', fixture: { kind: 'web', page: 'form' },
    prompt: 'x', success: { path: 'done', equals: true }, oracle: { screenshots: 0, calls: 1 }, caps: { calls: 5, seconds: 60 } };
  const rec = (leftovers?: Leftovers): RunRecord => ({ task, model: 'claude-code:sonnet', calls: [{ t: new Date().toISOString(), tool: 'accessibility', action: 'invoke', cls: 'act-name', ok: true, ms: 5, outcome: 'ok' }],
    fixture: { state: { done: true }, events: [] }, agent: { finalText: DONE_MARK, exitCode: 0, sigs: [], seconds: 3 }, ...(leftovers ? { leftovers } : {}) });
  const meta = { date: '2026-11-29', os: 'windows' as const, clawdcursor: '2.3.0', models: ['claude-code:sonnet'], skipped: [] };

  it('a row with survivors fails; the rest is only reported', () => {
    expect(score(rec(L({ bridgeAfterIdle: true }))).gate).toEqual({ pass: true, failures: [] });
    expect(score(rec()).gate.pass).toBe(true);
    const s = score(rec(L({ survivors: ['msedge.exe (pid 5)'] })));
    expect(s.gate.failures).toEqual(['left 1 process running after the server stopped: msedge.exe (pid 5)']);
    expect(leftoverFailure(L({ survivors: ['a (pid 1)', 'b (pid 2)', 'c (pid 3)', 'd (pid 4)', 'e (pid 5)'] }))).toBe(
      'left 5 processes running after the server stopped: a (pid 1), b (pid 2), c (pid 3), d (pid 4), +1 more');
  });

  it('across repeats takes the worst: survivors, processes, memory, a bridge still running', () => {
    const a = L({ afterRun: { procs: 2, mb: 900, names: ['node.exe'] }, bridgeAfterIdle: false });
    const b = L({ afterRun: { procs: 5, mb: 100, names: ['msedge.exe'] }, bridgeAfterIdle: true, survivors: ['msedge.exe (pid 9)'] });
    expect(worstLeftovers([a, undefined, b])).toEqual({ afterRun: b.afterRun, bridgeAfterIdle: true, survivors: ['msedge.exe (pid 9)'] });
    expect(worstLeftovers([undefined])).toBeUndefined();
    const row = aggregate([score(rec(a)), score(rec(b))]);
    expect(row.gate.pass).toBe(false);
    expect(row.leftovers?.survivors).toHaveLength(1);
  });

  it('prints one item per row and a total in the summary line', () => {
    const md = renderMarkdown(buildReport(meta, [score(rec(L({ survivors: ['msedge.exe (pid 5)'] })))]));
    expect(md).toContain('left running 1');
    expect(md).toContain('- web-sample: 4 processes, 312 MB at the end of the run (msedge.exe, powershell.exe); the bridge stopped when idle; 1 left after the stop (msedge.exe (pid 5))');
    expect(leftoverLine(L({ bridgeAfterIdle: undefined }))).toBe('4 processes, 312 MB at the end of the run (msedge.exe, powershell.exe); none left after the stop');
    expect(renderMarkdown(buildReport(meta, [score(rec())]))).not.toContain('left running');
  });
});
