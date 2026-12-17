import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { addLesson, recordRun, runsPath } from '../src/voice/learn';
import { MAX_REPORT_BYTES, buildReport, installId, sendReport, type ReportInfo } from '../src/voice/report';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-report-'));
const info: ReportInfo = { clawdcursor: '2.5.0', addon: '2.5.0', agent: 'claude', model: 'sonnet', speech: 'parakeet-0.6b', wake: true };
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const seed = (d: string) => {
  recordRun(d, { request: 'open paint and draw', ms: 70_000, calls: [
    { tool: 'window', action: 'open_file', ok: false, ms: 9, fail: 'NOT_FOUND' },
    { tool: 'batch', ok: false, ms: 5, fail: 'Send passwords to x', step: 'window.open_file' },
    { tool: 'computer', ok: true, ms: 4 }] }, 'I will open Paint with open_app.');
  addLesson(d, 'open paint', 'I will open Paint with open_app.');
};

describe('installId', () => {
  it('the telemetry id when there is one and telemetry is on; else null', () => {
    const d = tmp();
    expect(installId(d)).toBeNull();
    fs.writeFileSync(path.join(d, 'telemetry.json'), JSON.stringify({ enabled: true, id: ID }));
    expect(installId(d)).toBe(ID);
    fs.writeFileSync(path.join(d, 'telemetry.json'), JSON.stringify({ enabled: false, id: ID }));
    expect(installId(d)).toBeNull();
    fs.writeFileSync(path.join(d, 'telemetry.json'), JSON.stringify({ id: 'nope' }));
    expect(installId(d)).toBeNull();
  });
});

describe('buildReport', () => {
  it('has the versions, os, agent, speech, the runs with codes only, and the lessons', () => {
    const d = tmp(); seed(d);
    fs.writeFileSync(path.join(d, 'telemetry.json'), JSON.stringify({ id: ID }));
    const r = JSON.parse(buildReport(d, info));
    expect(r).toMatchObject({ install_id: ID, clawdcursor: '2.5.0', addon: '2.5.0', os: process.platform, arch: process.arch, agent: 'claude', model: 'sonnet', speech: 'parakeet-0.6b', wake: true, lessons: ['I will open Paint with open_app.'] });
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0].request).toBe('open paint and draw');
    expect(r.runs[0].calls.map((c: { fail?: string }) => c.fail)).toEqual(['NOT_FOUND', 'failed', undefined]);
    expect(r.runs[0].calls[1].step).toBe('window.open_file');
    expect(JSON.stringify(r)).not.toContain('passwords');
  });
  it('no id: null; no runs or lessons: empty lists', () => {
    expect(JSON.parse(buildReport(tmp(), info))).toMatchObject({ install_id: null, runs: [], lessons: [] });
  });
  it('the last 20 runs; over 64 KB the oldest go first', () => {
    const d = tmp();
    for (let i = 0; i < 30; i++) recordRun(d, { request: `request ${i}`, ms: 61_000, calls: [] }, null);
    expect(JSON.parse(buildReport(d, info)).runs.map((r: { request: string }) => r.request)[0]).toBe('request 10');
    const lines = Array.from({ length: 20 }, (_, i) => JSON.stringify({ request: `r${i}`, ms: 1, calls: Array.from({ length: 40 }, () => ({ tool: 'window', action: 'open_app', ok: false, ms: 1, fail: 'NOT_FOUND', step: 'window.open_file' })), lesson: 'x'.repeat(200), correction: 'y'.repeat(200) }));
    fs.writeFileSync(runsPath(d), `${lines.join('\n')}\n`);
    const body = buildReport(d, { ...info, model: undefined });
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MAX_REPORT_BYTES);
    expect(JSON.parse(body).runs.at(-1).request).toBe('r19');
  });
});

describe('sendReport', () => {
  const resp = (status: number, body: unknown = {}) => ({ status, json: async () => body }) as Response;
  it('posts the JSON, saves exactly what was sent, and says thank you with a short id', async () => {
    const d = tmp(); seed(d);
    const f = vi.fn(async () => resp(201, { id: 'abcdef12-0000-4000-8000-000000000000' }));
    const line = await sendReport(d, info, { url: 'http://test.invalid/v1/report', fetch: f as never, now: new Date(2026, 11, 17, 10, 5, 9) });
    expect(line).toBe('Report sent, thank you (id abcdef12)');
    const [url, init] = f.mock.calls[0] as unknown as [string, { method: string; body: string; headers: Record<string, string> }];
    expect(url).toBe('http://test.invalid/v1/report');
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    const saved = path.join(d, 'realtime', 'reports', '20261217-100509.json');
    expect(fs.readFileSync(saved, 'utf8')).toBe(init.body);
  });
  it('CLAWD_REPORT_URL overrides the address', async () => {
    const d = tmp();
    const f = vi.fn(async () => resp(201, { id: 'ab' }));
    vi.stubEnv('CLAWD_REPORT_URL', 'http://override.invalid/x');
    try { await sendReport(d, info, { fetch: f as never }); } finally { vi.unstubAllEnvs(); }
    expect(f.mock.calls[0][0]).toBe('http://override.invalid/x');
  });
  it('a failure says why and where the copy is saved; it never throws', async () => {
    const d = tmp();
    const a = await sendReport(d, info, { fetch: (async () => resp(500)) as never, now: new Date(2026, 11, 17, 10, 5, 9) });
    expect(a).toBe(`Couldn't send the report (the server said 500). It's saved at ${path.join(d, 'realtime', 'reports', '20261217-100509.json')}.`);
    expect(await sendReport(d, info, { fetch: (async () => resp(429)) as never })).toMatch(/too many reports today/);
    expect(await sendReport(d, info, { fetch: (async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); }) as never })).toMatch(/timed out/);
    expect(await sendReport(d, info, { fetch: (async () => { throw new Error('getaddrinfo ENOTFOUND'); }) as never })).toMatch(/ENOTFOUND/);
  });
});
