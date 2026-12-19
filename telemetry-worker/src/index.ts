/**
 * clawdcursor bug telemetry receiver (Cloudflare Worker + D1). A trust boundary: anyone can POST here, so every event is
 * checked field by field against the same lists the client uses (src/core/observability/telemetry-lists.ts). An event with
 * an unknown field, a wrong type or a value outside its list is dropped. The client's IP address and request headers are
 * never read or stored; the only time kept is the server's own receive time. Events older than 90 days are deleted daily.
 */

import { HOSTS, FAILED, ERROR_CLASSES, HELPERS, PS_BRIDGE_STEP, EXIT_REASONS, ARCHS, APP_KINDS, NAMES } from '../../src/core/observability/telemetry-lists';
import { RESULT_CODES } from '../../src/core/result-code-list';

interface D1Statement { bind(...values: unknown[]): D1Statement; run(): Promise<unknown>; first<T = Record<string, unknown>>(): Promise<T | null> }
interface D1Database { prepare(sql: string): D1Statement; batch(statements: D1Statement[]): Promise<unknown> }
/** The Workers Rate Limiting binding (wrangler.toml). Optional: without it nothing is limited. */
interface RateLimiter { limit(o: { key: string }): Promise<{ success: boolean }> }
export interface Env { DB: D1Database; LIMITER?: RateLimiter }

export const MAX_EVENTS = 50;
export const MAX_BODY = 32 * 1024;
export const MAX_REPORT_BODY = 64 * 1024;
/** Reports one install may send a day; reports with no install id share one smaller-than-global daily budget. */
export const REPORTS_PER_INSTALL_PER_DAY = 5;
export const ANON_REPORTS_PER_DAY = 50;
const RETENTION_MS = 90 * 24 * 3600 * 1000;

type Rule = (v: unknown) => boolean;
const oneOf = (...list: string[]): Rule => v => typeof v === 'string' && list.includes(v);
const match = (re: RegExp): Rule => v => typeof v === 'string' && re.test(v);
const int = (max: number): Rule => v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const list = (rule: Rule, max: number): Rule => v => Array.isArray(v) && v.length <= max && v.every(rule);
const record = (fields: Record<string, Rule>): Rule => v =>
  !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === Object.keys(fields).length
  && Object.entries(fields).every(([k, r]) => r((v as Record<string, unknown>)[k]));


const NUM = int(2 ** 31 - 1);   // the client clamps to this
const NAME = oneOf(...NAMES, 'other');   // a closed list: the registered tool and action names, else "other"
const NAME_SHAPE = /^[a-z][a-z0-9_-]{0,39}$/;
const own = <T>(o: Record<string, T>, k: string): T | null => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);
const COMMON: Record<string, Rule> = {
  id: match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  v: match(/^\d{1,3}\.\d{1,3}\.\d{1,4}(-[0-9A-Za-z.]{1,20})?$/),
  os: oneOf('win32', 'darwin', 'linux', 'other'),
};

/** Per event: field → [rule, required]. */
const EVENTS: Record<string, Record<string, [Rule, boolean]>> = {
  start: {
    osVer: [int(1000), true], arch: [oneOf(...ARCHS, 'other'), true], node: [int(1000), true],
    host: [oneOf(...HOSTS.map(([, h]) => h), 'other', 'unknown'), true],
    surface: [oneOf('compact', 'granular'), true],
  },
  crash: {
    kind: [oneOf('uncaught', 'rejection'), true],
    cls: [oneOf(...ERROR_CLASSES, 'other'), true],
    code: [match(/^(E[A-Z0-9]{1,20}|ERR_[A-Z0-9_]{1,40})$/), false],
    frames: [list(match(/^[\w.-]{1,40}(\/[\w.-]{1,60}){0,6}\.(js|ts|cjs|mjs):\d{1,7}$/), 10), true],
  },
  exit: {
    reason: [oneOf(...EXIT_REASONS.map(([, r]) => r), 'other'), true],
    tool: [NAME, false], action: [NAME, false], ms: [NUM, false],
  },
  call_failed: {
    tool: [NAME, true], action: [NAME, false], code: [oneOf(...RESULT_CODES), false],
    outcome: [oneOf(...FAILED), true], ms: [NUM, true], app: [oneOf(...APP_KINDS), true],
  },
  slow_call: {
    tool: [NAME, true], action: [NAME, false], ms: [NUM, true],
    steps: [list(record({ name: v => oneOf(...HELPERS, 'other')(v) || match(PS_BRIDGE_STEP)(v), ms: NUM, n: NUM }), 10), true],
  },
};

export type Event = Record<string, unknown> & { event: string; id: string; v: string; os: string };

/** One event: every field known, of the right type and value, nothing missing that is required. */
export function validEvent(e: unknown): e is Event {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
  const o = e as Record<string, unknown>;
  // Own properties only: "constructor" or "toString" must not find Object.prototype's members and pass as a rule.
  const fields = typeof o.event === 'string' ? own(EVENTS, o.event) : null;
  if (!fields) return false;
  for (const [k, v] of Object.entries(o)) {
    if (k === 'event') continue;
    const rule = own(COMMON, k) ?? own(fields, k)?.[0];
    if (!rule || !rule(v)) return false;
  }
  return Object.keys(COMMON).every(k => k in o) && Object.entries(fields).every(([k, [, required]]) => !required || k in o);
}

/** A name that has the shape of one but is not on the list (a tool added since this Worker was deployed) is stored as "other". */
function knownNames(e: unknown): unknown {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return e;
  const o = { ...(e as Record<string, unknown>) };
  for (const k of ['tool', 'action']) {
    const v = o[k];
    if (typeof v === 'string' && NAME_SHAPE.test(v) && !(NAMES as readonly string[]).includes(v)) o[k] = 'other';
  }
  return o;
}

/** A request body: the valid events in it, or null when the body itself is wrong (not a JSON array, too big, too many). */
export function validate(body: string): Event[] | null {
  if (new TextEncoder().encode(body).length > MAX_BODY) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length > MAX_EVENTS) return null;
  return parsed.map(knownNames).filter(validEvent);
}

// ── POST /v1/report: an optional report the person chose to send from the pill (clawdcursor realtime) ──

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const short = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 40;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const REPORT_KEYS = ['install_id', 'clawdcursor', 'addon', 'os', 'arch', 'agent', 'model', 'speech', 'wake', 'runs', 'lessons'];

export interface Report {
  install_id: string | null; clawdcursor: string; addon: string; os: string; arch: string; agent: string;
  model: string | null; speech: string | null; wake: boolean; runs: Record<string, unknown>[]; lessons: string[];
}

/** The report body: a JSON object with exactly the fields the client sends, short strings, capped arrays; null when anything is off. */
export function validateReport(body: string): Report | null {
  if (new TextEncoder().encode(body).length > MAX_REPORT_BODY) return null;
  let o: unknown;
  try { o = JSON.parse(body); } catch { return null; }
  if (!isObj(o) || Object.keys(o).some(k => !REPORT_KEYS.includes(k))) return null;
  if (!(o.install_id === null || (typeof o.install_id === 'string' && UUID.test(o.install_id)))) return null;
  if (![o.clawdcursor, o.addon, o.os, o.arch, o.agent].every(short)) return null;
  if (!(o.model === null || short(o.model)) || !(o.speech === null || short(o.speech)) || typeof o.wake !== 'boolean') return null;
  if (!Array.isArray(o.runs) || o.runs.length > 20 || !o.runs.every(r => isObj(r) && JSON.stringify(r).length <= 8000)) return null;
  if (!Array.isArray(o.lessons) || o.lessons.length > 50 || !o.lessons.every(l => typeof l === 'string' && l.length <= 400)) return null;
  return o as unknown as Report;
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function handleReport(request: Request, env: Env): Promise<Response> {
  if (env.LIMITER && !(await env.LIMITER.limit({ key: 'report' })).success) return new Response(null, { status: 429 });
  if (Number(request.headers.get('content-length')) > MAX_REPORT_BODY) return new Response(null, { status: 413 });
  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_REPORT_BODY) return new Response(null, { status: 413 });
  const report = validateReport(new TextDecoder().decode(raw));
  if (!report) return new Response(null, { status: 400 });
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const counted = report.install_id
    ? await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE install_id = ? AND day = ?').bind(report.install_id, day).first<{ n: number }>()
    : await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE install_id IS NULL AND day = ?').bind(day).first<{ n: number }>();
  if ((counted?.n ?? 0) >= (report.install_id ? REPORTS_PER_INSTALL_PER_DAY : ANON_REPORTS_PER_DAY)) return new Response(null, { status: 429 });
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO reports (received_at, day, report_id, install_id, version, os, agent, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(now, day, id, report.install_id, report.clawdcursor, report.os, report.agent, JSON.stringify(report)).run();
  return json(201, { id });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path !== '/v1/events' && path !== '/v1/report') return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (path === '/v1/report') return handleReport(request, env);
    // One shared budget for the whole endpoint, so a flood cannot use up the D1 write quota. The client's address is never read.
    if (env.LIMITER && !(await env.LIMITER.limit({ key: 'ingest' })).success) return new Response(null, { status: 429 });
    // Before reading: a body declared too big is never buffered. The check after the read catches one that is not declared.
    if (Number(request.headers.get('content-length')) > MAX_BODY) return new Response(null, { status: 413 });
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_BODY) return new Response(null, { status: 413 });
    const events = validate(new TextDecoder().decode(raw));
    if (!events) return new Response(null, { status: 400 });
    if (events.length) {
      const now = Date.now();
      const day = new Date(now).toISOString().slice(0, 10);
      const insert = env.DB.prepare('INSERT INTO events (received_at, day, event, install_id, version, os, tool, action, code, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      await env.DB.batch(events.map(e => {
        const { event, id, v, os, tool, action, code, ...rest } = e;
        return insert.bind(now, day, event, id, v, os, tool ?? null, action ?? null, code ?? null, JSON.stringify(rest));
      }));
    }
    return new Response(null, { status: 204 });
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    // By day, which has an index: a delete on received_at would read every row.
    const cutoff = new Date(Date.now() - RETENTION_MS).toISOString().slice(0, 10);
    await env.DB.prepare('DELETE FROM events WHERE day < ?').bind(cutoff).run();
    await env.DB.prepare('DELETE FROM reports WHERE day < ?').bind(cutoff).run();
  },
};
