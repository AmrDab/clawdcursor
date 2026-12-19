/**
 * The optional report: the pill menu's "Send report..." shows a card, and only on Send does anything leave this computer. It holds
 * what was asked of realtime, each step's name, time and error code, and the lessons: no screenshots, no screen text (a failed call's
 * text is cut to its result code or "failed"). Exactly what was sent is kept in <dataDir>/realtime/reports/. The receiver is
 * telemetry-worker (POST /v1/report).
 */
import * as fs from 'fs';
import * as path from 'path';
import { readLessons, runsPath, safeNames, type CallRec } from './learn';

export const REPORT_URL = 'https://telemetry.clawdcursor.com/v1/report';
export const MAX_REPORT_BYTES = 64 * 1024;
export const REPORT_RUNS = 20;
const SEND_TIMEOUT_MS = 10_000;
const RUN_CHARS = 7_500;   // the receiver refuses a run over 8000

export const REPORT_QUESTION = 'Realtime would like to send a report to the clawdcursor team. Resume sends it, End task cancels.';
export const REPORT_DETAIL = "It has what you asked realtime, each step's name, time and error code, and its lessons. No screenshots or screen text.";

export interface ReportInfo { clawdcursor: string; addon: string; agent: string; model?: string; speech?: string; wake: boolean }

/** The telemetry id when there is one and telemetry is not turned off; else null. */
export function installId(dataDir: string): string | null {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dataDir, 'telemetry.json'), 'utf8')) as { id?: unknown; enabled?: unknown };
    return s.enabled !== false && typeof s.id === 'string' && /^[0-9a-f-]{36}$/.test(s.id) ? s.id : null;
  } catch { return null; }
}

const IDENT = /^[a-z_]+\.[a-z_]+$/;
const CODE = /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|DEVIATION)$/;
const str = (v: unknown, n: number): string | undefined => (typeof v === 'string' ? v.slice(0, n) : undefined);

/** A run record as it is sent: calls with a code (or "failed") in place of any text. */
function reduceRun(r: Record<string, unknown>): Record<string, unknown> {
  const calls = (Array.isArray(r.calls) ? r.calls : []).slice(0, 40).map((c: Partial<CallRec>) => ({
    tool: str(c.tool, 40), ...(c.action ? { action: str(c.action, 40) } : {}), ok: c.ok !== false, ms: typeof c.ms === 'number' ? c.ms : 0,
    ...(c.ok === false ? { fail: c.fail && CODE.test(c.fail) ? c.fail : 'failed' } : {}),
    ...(c.step && IDENT.test(c.step) ? { step: c.step } : {}),
    ...(safeNames(c.missing).length ? { missing: safeNames(c.missing) } : {}),
    ...(safeNames(c.notTaken).length ? { notTaken: safeNames(c.notTaken) } : {}),
  }));
  const out: Record<string, unknown> = {
    t: str(r.t, 30), request: str(r.request, 300), ms: typeof r.ms === 'number' ? r.ms : 0, why: Array.isArray(r.why) ? r.why.filter((w): w is string => typeof w === 'string').slice(0, 5).map(w => w.slice(0, 60)) : [],
    calls, slowest: r.slowest ?? null, ...(r.correction ? { correction: str(r.correction, 200) } : {}), lesson: str(r.lesson, 200) ?? null,
  };
  while ((out.calls as unknown[]).length > 1 && JSON.stringify(out).length > RUN_CHARS) (out.calls as unknown[]).pop();
  return out;
}

export function lastRuns(dataDir: string, n = REPORT_RUNS): Record<string, unknown>[] {
  let lines: string[] = [];
  try { lines = fs.readFileSync(runsPath(dataDir), 'utf8').split('\n').filter(l => l.trim()); } catch { /* none */ }
  const runs: Record<string, unknown>[] = [];
  for (const l of lines.slice(-n)) { try { const o = JSON.parse(l); if (o && typeof o === 'object') runs.push(reduceRun(o)); } catch { /* a bad line */ } }
  return runs;
}

/** The report body: the oldest runs are dropped until it fits in 64 KB. */
export function buildReport(dataDir: string, info: ReportInfo): string {
  const runs = lastRuns(dataDir);
  const lessons = readLessons(dataDir).map(l => l.text.slice(0, 400)).slice(-50);
  const make = () => JSON.stringify({
    install_id: installId(dataDir), clawdcursor: info.clawdcursor.slice(0, 40), addon: info.addon.slice(0, 40), os: process.platform, arch: process.arch,
    agent: info.agent, model: info.model?.slice(0, 40) ?? null, speech: info.speech?.slice(0, 40) ?? null, wake: info.wake, runs, lessons,
  });
  let body = make();
  while (runs.length && Buffer.byteLength(body) > MAX_REPORT_BYTES) { runs.shift(); body = make(); }
  return body;
}

const stamp = (d: Date): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** Saves what is sent, sends it, and returns the line to show the person. Never throws. */
export async function sendReport(dataDir: string, info: ReportInfo, o: { url?: string; fetch?: typeof fetch; now?: Date } = {}): Promise<string> {
  const body = buildReport(dataDir, info);
  const file = path.join(dataDir, 'realtime', 'reports', `${stamp(o.now ?? new Date())}.json`);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); } catch { /* the line below still says where it would be */ }
  try {
    const res = await (o.fetch ?? fetch)(o.url ?? process.env.CLAWD_REPORT_URL ?? REPORT_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (res.status !== 201) throw new Error(res.status === 429 ? 'too many reports today' : `the server said ${res.status}`);
    const id = String(((await res.json().catch(() => ({}))) as { id?: unknown }).id ?? '').replace(/[^0-9a-f]/g, '').slice(0, 8);
    return `✓ Report sent. Thank you!${id ? ` (id ${id})` : ''}`;
  } catch (e) {
    const err = e as Error;
    const why = err.name === 'TimeoutError' || err.name === 'AbortError' ? 'timed out' : err.message.slice(0, 60);
    return `✗ Couldn't send the report (${why}). Saved at ${file}.`;
  }
}
