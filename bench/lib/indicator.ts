/**
 * The full-screen glow as the benchmark sees it. The daemon writes one JSON line per glow event to the file named by
 * CLAWD_INDICATOR_TRACE (src/core/banner.ts): spawn (paused or not), each command (ON, OFF, HIDE <ms>) and exit. This
 * reads that file. Not gated: how the indicator looks is the owner's call; the numbers make a change visible.
 */
import * as fs from 'fs';

/** The trace's file name inside a run's own directory. */
export const INDICATOR_TRACE_FILE = 'indicator-trace.jsonl';

/** Shown, then hidden, then shown again within this long, is one flash. */
export const FLASH_MS = 2000;

export interface IndicatorStats {
  /** Time the amber glow was visible (a HIDE does not count), in ms. */
  glowMs: number;
  /** Times the glow went up from down (the paused, blue glow is not counted). */
  stretches: number;
  /** Shown to hidden (OFF or HIDE) and back to shown within FLASH_MS. */
  flashes: number;
}

interface TraceLine { t: number; ev: 'spawn' | 'cmd' | 'exit'; cmd?: string; paused?: boolean }

export function parseTrace(text: string): TraceLine[] {
  const out: TraceLine[] = [];
  for (const l of text.split('\n')) {
    try { const e = JSON.parse(l) as TraceLine; if (typeof e.t === 'number') out.push(e); } catch { /* a torn last line */ }
  }
  return out;
}

/** The numbers of a trace; the glow starts hidden, and an unfinished stretch ends at the last event. */
export function indicatorStats(lines: TraceLine[]): IndicatorStats {
  const s: IndicatorStats = { glowMs: 0, stretches: 0, flashes: 0 };
  let on = false, paused = false, hideUntil: number | null = null;
  let shownAt: number | null = null;   // when the glow became visible
  let hiddenAt: number | null = null;  // when it was hidden by a command (OFF / HIDE), while it is still hidden
  const show = (t: number) => {
    if (shownAt !== null) return;
    shownAt = t;
    if (hiddenAt !== null && t - hiddenAt <= FLASH_MS) s.flashes++;
    hiddenAt = null;
  };
  const hide = (t: number, byCommand: boolean) => {
    if (shownAt === null) return;
    if (!paused) s.glowMs += t - shownAt;
    shownAt = null;
    hiddenAt = byCommand && !paused ? t : null;
  };
  const settle = (t: number) => { if (hideUntil !== null && hideUntil <= t) { const u = hideUntil; hideUntil = null; if (on) show(u); } };
  for (const e of [...lines].sort((a, b) => a.t - b.t)) {
    settle(e.t);
    if (e.ev === 'spawn') { hide(e.t, false); on = false; hideUntil = null; paused = !!e.paused; }
    else if (e.ev === 'exit') { hide(e.t, false); on = false; hideUntil = null; }
    else if (e.cmd === 'ON') { if (!on && !paused) s.stretches++; on = true; if (hideUntil === null) show(e.t); }
    else if (e.cmd === 'OFF') { on = false; hideUntil = null; hide(e.t, true); }
    else if (e.cmd?.startsWith('HIDE')) {
      if (shownAt !== null) { hide(e.t, true); hideUntil = e.t + (Number(e.cmd.split(' ')[1]) || 0); }
    }
  }
  const last = lines.length ? Math.max(...lines.map(l => l.t)) : 0;
  settle(last);
  hide(last, false);
  return s;
}

/** The stats of a run's trace file; undefined when there is none (an older build writes nothing). */
export function readIndicator(file: string): IndicatorStats | undefined {
  try { return indicatorStats(parseTrace(fs.readFileSync(file, 'utf8'))); } catch { return undefined; }
}

/** The worst of several runs (--repeats): the most flashes, stretches and glow time. */
export function worstIndicator(xs: Array<IndicatorStats | undefined>): IndicatorStats | undefined {
  const v = xs.filter((x): x is IndicatorStats => !!x);
  if (!v.length) return undefined;
  return { glowMs: Math.max(...v.map(x => x.glowMs)), stretches: Math.max(...v.map(x => x.stretches)), flashes: Math.max(...v.map(x => x.flashes)) };
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** A row's cell: "4.2s / 3 / 1". */
export const indicatorCell = (i?: IndicatorStats) => i ? `${secs(i.glowMs)} / ${i.stretches} / ${i.flashes}` : '-';

/** ", glow flashes N" for the summary line; empty when no row has a trace. */
export function indicatorTotal(rows: Array<{ indicator?: IndicatorStats }>): string {
  const t = rows.filter(r => r.indicator);
  return t.length ? `, glow flashes ${t.reduce((n, r) => n + r.indicator!.flashes, 0)}` : '';
}
