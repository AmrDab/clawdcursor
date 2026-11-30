import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { indicatorStats, indicatorTotal, parseTrace, readIndicator, worstIndicator } from '../lib/indicator';
import { renderMarkdown, type Report, type Score } from '../lib/scorer';

type L = [number, string];
/** Trace lines from [ms, event]: "spawn", "spawn paused", "exit", or a command. */
const trace = (...xs: L[]) => xs.map(([t, e]) => e.startsWith('spawn') ? { t, ev: 'spawn' as const, paused: e.endsWith('paused') }
  : e === 'exit' ? { t, ev: 'exit' as const } : { t, ev: 'cmd' as const, cmd: e });

describe('indicatorStats', () => {
  it('a steady glow is no flash', () => {
    expect(indicatorStats(trace([0, 'spawn'], [100, 'ON'], [5100, 'OFF']))).toEqual({ glowMs: 5000, stretches: 1, flashes: 0 });
  });
  it('OFF then ON after 1 s is one flash and two stretches', () => {
    expect(indicatorStats(trace([0, 'spawn'], [0, 'ON'], [2000, 'OFF'], [3000, 'ON'], [5000, 'OFF']))).toMatchObject({ glowMs: 4000, stretches: 2, flashes: 1 });
  });
  it('ON, OFF, ON after 3 s is no flash', () => {
    expect(indicatorStats(trace([0, 'spawn'], [0, 'ON'], [2000, 'OFF'], [5000, 'ON'], [6000, 'OFF'])).flashes).toBe(0);
  });
  it('HIDE 300 inside a stretch is one flash and does not split it', () => {
    expect(indicatorStats(trace([0, 'spawn'], [0, 'ON'], [1000, 'HIDE 300'], [3000, 'OFF']))).toEqual({ glowMs: 2700, stretches: 1, flashes: 1 });
  });
  it('a HIDE that runs into OFF comes back to nothing', () => {
    expect(indicatorStats(trace([0, 'spawn'], [0, 'ON'], [1000, 'HIDE 300'], [1100, 'OFF'])).flashes).toBe(0);
  });
  it('a respawn is no flash, and the paused glow is not counted', () => {
    expect(indicatorStats(trace([0, 'spawn'], [0, 'ON'], [1000, 'exit'], [1100, 'spawn paused'], [1100, 'ON'], [4000, 'exit']))).toEqual({ glowMs: 1000, stretches: 1, flashes: 0 });
  });
  it('an unfinished stretch ends at the last event; no trace gives zeros', () => {
    expect(indicatorStats(trace([0, 'spawn'], [0, 'ON'], [800, 'HIDE 50']))).toEqual({ glowMs: 800, stretches: 1, flashes: 0 });
    expect(indicatorStats([])).toEqual({ glowMs: 0, stretches: 0, flashes: 0 });
  });
});

describe('reading the trace', () => {
  it('skips a torn last line, and a missing file is undefined', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ind-'));
    const f = path.join(dir, 't.jsonl');
    fs.writeFileSync(f, '{"t":0,"ev":"spawn","paused":false}\n{"t":10,"ev":"cmd","cmd":"ON"}\n{"t":20,"ev":"cmd","cm');
    expect(parseTrace(fs.readFileSync(f, 'utf8'))).toHaveLength(2);
    expect(readIndicator(f)).toMatchObject({ stretches: 1 });
    expect(readIndicator(path.join(dir, 'none'))).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('takes the worst of several runs', () => {
    expect(worstIndicator([{ glowMs: 1, stretches: 3, flashes: 0 }, undefined, { glowMs: 9, stretches: 1, flashes: 2 }])).toEqual({ glowMs: 9, stretches: 3, flashes: 2 });
    expect(worstIndicator([undefined])).toBeUndefined();
  });
});

describe('the report', () => {
  const row = { task: 't1', model: 'm', archetype: 'web-form', mechanisms: ['M1'], manual: false, success: true, calls: 1, oracleCalls: 1, roundTrips: 1,
    screenshots: 0, oracleScreenshots: 0, screenshotRatio: null, actName: 1, actCoords: 0, byName: 1, byCoords: 0, errors: 0, falseSuccesses: 0, falseOk: 0,
    falseDone: false, reloaded: false, loops: 0, runs: 1, successes: 1, seconds: 3, tokens: null, usd: null, gate: { pass: true, failures: [] },
    indicator: { glowMs: 4200, stretches: 3, flashes: 1 } } as Score;
  const report = { meta: { os: 'windows', clawdcursor: '1', date: 'd', models: ['m'], skipped: [] }, gate: { status: 'PASS', gated: 1, failed: 0, agentErrors: 0 }, scores: [row] } as unknown as Report;
  it('shows glow time, stretches and flashes per row and the flashes in the summary', () => {
    const md = renderMarkdown(report);
    expect(md).toContain('| 0 | 4.2s / 3 / 1 | 3s |');
    expect(md).toContain('glow flashes 1.');
    expect(indicatorTotal([{}])).toBe('');
  });
});
