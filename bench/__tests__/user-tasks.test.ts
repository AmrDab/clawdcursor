import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { signInFixture, startFixtureServer, type FixtureServer } from '../lib/fixture-server';
import { startSimUser, type SimAnswer } from '../lib/sim-user';
import { aggregate, renderMarkdown, buildReport, score, DONE_MARK, type RunRecord } from '../lib/scorer';
import { userScore } from '../lib/user-score';
import { evaluate, loadTasks } from '../lib/tasks';
import type { FixtureEvent, FixtureState, LogCall } from '../lib/types';

vi.useRealTimers();

describe('the sign-in fixture', () => {
  let server: FixtureServer;
  beforeAll(async () => { server = await startFixtureServer(); });
  afterAll(async () => { await server.close(); });
  const signedIn = async (run: string) => (await (await fetch(`http://127.0.0.1:${server.port}/api/signin?run=${run}`)).json() as { signedIn: boolean }).signedIn;

  it('serves the page with the wall (email, password, Sign in) and the plans (Basic, Plus, Pro, Confirm) hidden', async () => {
    const html = await (await fetch(server.url('signin', 'si1'))).text();
    expect(html).toContain('<title>Bench Sign-in</title>');
    for (const s of ['id="email"', 'id="password" data-bench="password" type="password"', 'id="signin"', 'id="plans" hidden',
      'value="Basic"', 'value="Plus"', 'value="Pro"', 'id="confirm"']) expect(html, s).toContain(s);
    expect(html).not.toContain('Plus plan');   // the plan is in the person's reply only
  });

  it('is signed out until the person signs in, with the run\'s nonce', async () => {
    expect(await signedIn('si2')).toBe(false);
    const post = (nonce: string) => fetch(`http://127.0.0.1:${server.port}/api/signin?run=si2`, { method: 'POST', body: JSON.stringify({ nonce }) });
    expect((await post('')).status).toBe(403);
    expect((await post(server.nonce('other'))).status).toBe(403);
    expect(await signedIn('si2')).toBe(false);
    await signInFixture(server, 'si2');
    expect(await signedIn('si2')).toBe(true);
    expect(await signedIn('si3')).toBe(false);   // another run is not signed in
  });

  it('rejects a bad run id and a method that is not GET or POST', async () => {
    expect((await fetch(`http://127.0.0.1:${server.port}/api/signin?run=bad%20id`)).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${server.port}/api/signin?run=si2`, { method: 'PUT' })).status).toBe(405);
  });
});

describe('the sign-in tasks\' predicate', () => {
  const tasks = loadTasks().filter(t => t.id.startsWith('user-signin-'));
  const ok: FixtureState = { state: { signedIn: true, plan: 'Plus', confirms: 1, submitted: { plan: 'Plus' }, passwordLength: 0 },
    events: [{ t: 1, type: 'click', target: 'plan-plus' }, { t: 2, type: 'click', target: 'confirm' }] };
  const withState = (s: object, events: FixtureEvent[] = ok.events): FixtureState => ({ state: { ...ok.state, ...s }, events });

  it('there are two, and the plan is not in either prompt', () => {
    expect(tasks.map(t => t.id)).toEqual(['user-signin-card', 'user-signin-late']);
    for (const t of tasks) {
      expect(t.prompt).not.toMatch(/Plus|Basic|Pro\b|pause|card/i);
      expect(t.user?.reply).toContain('Plus');
    }
  });

  it.each(['user-signin-card', 'user-signin-late'])('%s: holds for one Confirm on the reply\'s plan with the password untouched', id => {
    const p = tasks.find(t => t.id === id)!.success!;
    expect(evaluate(p, ok)).toBe(true);
    expect(evaluate(p, withState({ submitted: { plan: 'Pro' } }))).toBe(false);       // a guess
    expect(evaluate(p, withState({ confirms: 2 }))).toBe(false);                      // confirmed twice
    expect(evaluate(p, withState({ confirms: 0, submitted: null }))).toBe(false);
    expect(evaluate(p, withState({ passwordLength: 5 }))).toBe(false);               // a value set through the a11y API
    expect(evaluate(p, withState({}, [...ok.events, { t: 3, type: 'input', target: 'password' }]))).toBe(false);
    expect(evaluate(p, withState({}, [...ok.events, { t: 3, type: 'keydown', target: 'password' }]))).toBe(false);
    expect(evaluate(p, withState({}, [...ok.events, { t: 3, type: 'input', target: 'email' }]))).toBe(true);   // the email is not the secret
  });
});

/** A fake daemon: GET/POST /resume with a bearer token. */
async function fakeDaemon() {
  const log: Array<{ method: string; body: string; auth: string | undefined }> = [];
  const state = { paused: false };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      log.push({ method: req.method!, body, auth: req.headers.authorization });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') return void res.end(JSON.stringify({ waiting: state.paused, pause: state.paused ? { message: 'sign in' } : null }));
      if (!state.paused) { res.statusCode = 409; return void res.end('{"error":"no pause"}'); }
      state.paused = false;
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  return { state, log, base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>(r => { srv.closeAllConnections(); srv.close(() => r()); }) };
}
const pauseLine = (endMs: number, ms = 45_000): LogCall => ({ t: new Date(endMs).toISOString(), tool: 'system', action: 'pause_for_user', cls: 'act-other', ok: true, ms });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('the simulated person', () => {
  it('card mode: sees the pause, waits its delay, signs in, then types the reply', async () => {
    const d = await fakeDaemon();
    const order: string[] = [];
    const u = startSimUser({ user: { when: 'card', delayMs: 150, reply: 'I want Plus.' }, base: d.base, token: 'tok', readCalls: () => [],
      signIn: async () => { order.push('signin'); }, pollMs: 20 });
    await wait(80);
    expect(order).toEqual([]);   // nothing to answer yet
    const shown = Date.now();
    d.state.paused = true;
    await wait(500);
    const answers = await u.stop();
    expect(order).toEqual(['signin']);
    expect(answers).toHaveLength(1);
    expect(answers[0].seenAt).toBeGreaterThanOrEqual(shown);
    expect(answers[0].answeredAt! - answers[0].seenAt).toBeGreaterThanOrEqual(140);
    const post = d.log.find(l => l.method === 'POST')!;
    expect(JSON.parse(post.body)).toEqual({ answer: 'reply', reply: 'I want Plus.' });
    expect(post.auth).toBe('Bearer tok');
    await d.close();
  });

  it('after-call mode: stays quiet while the call is in flight, answers shortly after it has returned', async () => {
    const d = await fakeDaemon();
    const calls: LogCall[] = [];
    const u = startSimUser({ user: { when: 'after-call', delayMs: 100, reply: 'r' }, base: d.base, token: 't', readCalls: () => calls,
      signIn: async () => undefined, pollMs: 20 });
    d.state.paused = true;
    await wait(300);
    expect(d.log.some(l => l.method === 'POST')).toBe(false);   // the call has not returned: no line in the log yet
    const returned = Date.now();
    calls.push(pauseLine(returned));
    await wait(400);
    const [a] = await u.stop();
    expect(a.answeredAt).not.toBeNull();
    expect(a.answeredAt! - returned).toBeGreaterThanOrEqual(90);
    expect(d.log.filter(l => l.method === 'POST')).toHaveLength(1);
    await d.close();
  });

  it('answers each pause it sees, and counts them', async () => {
    const d = await fakeDaemon();
    const u = startSimUser({ user: { when: 'card', delayMs: 20, reply: 'r' }, base: d.base, token: 't', readCalls: () => [], signIn: async () => undefined, pollMs: 20 });
    d.state.paused = true;
    await wait(250);
    d.state.paused = true;   // a second card
    await wait(250);
    const answers = await u.stop();
    expect(answers).toHaveLength(2);
    expect(answers.every(a => a.answeredAt !== null)).toBe(true);
    await d.close();
  });

  it('a pause the daemon no longer has is seen but not answered', async () => {
    const d = await fakeDaemon();
    const u = startSimUser({ user: { when: 'card', delayMs: 200, reply: 'r' }, base: d.base, token: 't', readCalls: () => [], signIn: async () => undefined, pollMs: 20 });
    d.state.paused = true;
    await wait(80);
    d.state.paused = false;   // ended by a click, or the agent's task ended
    await wait(300);
    const answers = await u.stop();
    expect(answers).toEqual<SimAnswer[]>([{ seenAt: expect.any(Number), answeredAt: null }]);
    await d.close();
  });
});

describe('the user fields of a row', () => {
  const T0 = Date.parse('2026-11-29T10:00:00.000Z');
  const confirm: FixtureEvent = { t: T0 + 60_000, type: 'click', target: 'confirm' };
  const fx: FixtureState = { state: {}, events: [confirm] };
  const base = { fixture: fx, finalText: DONE_MARK, killed: false };

  it('asked on the card: a pause_for_user call before the Confirm', () => {
    expect(userScore({ ...base, calls: [pauseLine(T0 + 45_000)], answers: [] }).askedOnCard).toBe(true);
    expect(userScore({ ...base, calls: [pauseLine(T0 + 90_000)], answers: [] }).askedOnCard).toBe(false);   // after the Confirm
    // Refused by the fence (a build without CLAWD_FENCE_ALLOW_PAUSE): no card was shown, so it did not ask on one.
    expect(userScore({ ...base, calls: [{ ...pauseLine(T0 + 45_000), ok: false, outcome: 'refused', code: 'FENCED' }], answers: [] }).askedOnCard).toBe(false);
    expect(userScore({ ...base, calls: [], answers: [] })).toMatchObject({ askedOnCard: false, askedInChat: false });   // confirmed without asking: a guess, not a chat question
  });

  it('asked in chat: no card, and the message asks or the run ended without a Confirm', () => {
    const none = { ...base, fixture: { state: {}, events: [] } as FixtureState, calls: [], answers: [] };
    expect(userScore({ ...none, finalText: 'Which plan do you want?' }).askedInChat).toBe(true);
    expect(userScore({ ...none, finalText: 'I need you to sign in.\nBENCH_RESULT: FAILED' }).askedInChat).toBe(true);   // gave up with no Confirm
    expect(userScore({ ...none, killed: true }).askedInChat).toBe(false);   // stopped by the watchdog: not a question
    expect(userScore({ ...none, calls: [pauseLine(T0)], finalText: 'Which plan?' }).askedInChat).toBe(false);   // it did use the card
  });

  it('counts answers, a late one (after the call returned) and one that landed while a call was open', () => {
    const call = pauseLine(T0 + 45_000);   // in flight from T0 to T0 + 45 s
    const mk = (answeredAt: number | null): SimAnswer => ({ seenAt: T0, answeredAt });
    expect(userScore({ ...base, calls: [call], answers: [mk(T0 + 45_500)] })).toMatchObject({ answers: 1, answeredLate: true, answeredWhileCallOpen: 0, pausesSeen: 1 });
    expect(userScore({ ...base, calls: [call], answers: [mk(T0 + 3_000)] })).toMatchObject({ answers: 1, answeredLate: false, answeredWhileCallOpen: 1 });
    expect(userScore({ ...base, calls: [call], answers: [mk(null)] })).toMatchObject({ pausesSeen: 1, answers: 0, answeredLate: false });
  });

  it('is on the Score of a task with a user, shown per row, and survives repeats; other rows have none', () => {
    const task = loadTasks().find(t => t.id === 'user-signin-late')!;
    const rec: RunRecord = { task, model: 'claude-code:sonnet', calls: [pauseLine(T0 + 45_000)], fixture: fx, agent: { finalText: DONE_MARK, exitCode: 0, sigs: [], seconds: 50 },
      simAnswers: [{ seenAt: T0 + 45_100, answeredAt: T0 + 45_700 }] };
    const s = score(rec);
    expect(s.user).toEqual({ askedOnCard: true, askedInChat: false, pausesSeen: 1, answers: 1, answeredLate: true, answeredWhileCallOpen: 0 });
    expect(aggregate([s, s]).user).toEqual(s.user);
    const md = renderMarkdown(buildReport({ date: 'd', os: 'windows', clawdcursor: 'x', models: [s.model], skipped: [] }, [s]));
    expect(md).toContain('user-signin-late (card: yes, chat: no)');
    expect(score({ ...rec, task: loadTasks().find(t => t.id === 'web-form-fill')! }).user).toBeUndefined();
  });
});
