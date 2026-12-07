/**
 * Browser snapshot with refs, against a real headless Edge or Chrome attached over CDP as clawdcursor attaches to a user's
 * browser (connect on a debug port), with its own temporary profile. Skipped when no browser can start.
 *
 * The pages come from two local HTTP servers: the app on 127.0.0.1, a "player" on localhost. Those are two sites, so the
 * player's iframe is a real out-of-process iframe (the case the snapshot exists for: a cross-origin homework player whose
 * fields have no label). Every element gets a ref; an act by ref goes to that element and is read back; a stale ref is
 * refused at once; a password or card value never appears in any output.
 */
/* global document, location -- the callbacks passed to evaluate run in the page */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import * as http from 'http';
import * as net from 'net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { chromium, type Frame, type Page } from 'playwright-core';
import { CDPDriver } from '../platform/cdp-driver';
import { getEdgePaths, getChromePaths } from '../platform/browser-config';
import { classifyResult } from '../core/result-codes';
import { getCdpTools } from '../tools/cdp';
import { buildUnifiedTools } from '../tools/projected/tools';

const QUIZ = `<!doctype html><title>Unit 4 quiz</title><body>
  <h2>Question 3</h2>
  <p>Convert each length</p>
  <table>
    <thead><tr><th>Metres</th><th>Centimetres</th></tr></thead>
    <tbody><tr><td>2 m</td><td><input type="number" id="c1"></td></tr><tr><td>5 m</td><td><input type="number" id="c2"></td></tr></tbody>
  </table>
  <p>Choose the unit</p>
  <select id="unit"><option>Select…</option><option value="cm">cm</option><option value="m">m</option><option value="km">km</option></select>
  <p>What is 7 × 6? <input id="q" type="text"> apples</p>
  <label>Password <input type="password" id="pw" value="hunter2-secret"></label>
  <input id="cc" autocomplete="cc-number" value="4111-secret">
  <p>Which is a prime number?</p>
  <div class="opts">
    <div style="cursor:pointer" onclick="document.body.dataset.picked=this.textContent">A. 9</div>
    <div style="cursor:pointer" onclick="document.body.dataset.picked=this.textContent">B. 7</div>
  </div>
  <label><input type="checkbox" id="agree"> I agree</label>
  <p>Type here <input id="k" onkeydown="document.body.dataset.key=event.key"></p>
  <button>Check answer</button>
</body>`;

/** Secret fields that are not a text input, and two parts whose fields and buttons share their names. */
const MORE = `<!doctype html><title>More</title><body>
  <label>Exp month <select id="m" autocomplete="cc-exp-month"><option>01</option><option selected>07</option></select></label>
  <label>Exp year <select id="y" autocomplete="cc-exp-year"><option>2028</option><option selected>2029</option></select></label>
  <div id="otp" contenteditable="true" aria-label="Code" autocomplete="one-time-code">839201</div>
  <p>a) 3+4 = <input aria-label="Answer" id="a1"></p>
  <p>b) 5+6 = <input aria-label="Answer" id="a2"></p>
</body>`;
/** A player that moves to its next question by pushState and reuses its option nodes; or only rewrites them. */
const PLAYER = `<!doctype html><title>Player</title><body>
  <p id="q">What is 2+2?</p>
  <div class="opts">
    <div style="cursor:pointer" onclick="document.body.dataset.picked=this.textContent">4</div>
    <div style="cursor:pointer" onclick="document.body.dataset.picked=this.textContent">5</div>
  </div>
  <button onclick="history.pushState(null, '', '#q2'); q.textContent='What is 3+3?'; const o=document.querySelectorAll('.opts div'); o[0].textContent='9'; o[1].textContent='6'">Next</button>
  <button onclick="const o=document.querySelectorAll('.opts div'); o[0].textContent='9'; o[1].textContent='6'">Rewrite</button>
</body>`;

let appPort = 0;
let playerPort = 0;
const page = (body: string) => `<!doctype html><title>Host</title><body>${body}</body>`;
const ROUTES: Record<string, () => string> = {
  '/quiz': () => QUIZ,
  '/more': () => MORE,
  '/player': () => PLAYER,
  '/cross-player': () => page(`<iframe src="http://localhost:${playerPort}/player" title="Player" style="width:600px;height:400px"></iframe>`),
  '/same': () => page(`<p>Host page</p><iframe src="/quiz" title="Quiz player" style="width:900px;height:1200px"></iframe>`),
  '/cross': () => page(`<p>Host page</p><iframe src="http://localhost:${playerPort}/quiz" title="Quiz player" style="width:900px;height:1200px"></iframe>`),
  '/blank': () => page('<p>start</p>'),
};

const servers: http.Server[] = [];
let proc: ChildProcess | null = null;
let profile = '';
let cdpPort = 0;
let d: CDPDriver | null = null;

function serve(): Promise<number> {
  const s = http.createServer((req, res) => {
    const body = ROUTES[new URL(req.url ?? '/', 'http://x').pathname]?.();
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? '');
  });
  servers.push(s);
  return new Promise(r => s.listen(0, '127.0.0.1', () => r((s.address() as net.AddressInfo).port)));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
  });
}

async function up(port: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.ok, () => false)) return true;
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

beforeAll(async () => {
  appPort = await serve();
  playerPort = await serve();
  const exe = [...getEdgePaths(), ...getChromePaths()].find(p => fs.existsSync(p));
  if (!exe) return;
  cdpPort = await freePort();
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-snapshot-profile-'));
  // The test setup points USERPROFILE at a scratch folder; the browser needs the real one to start.
  const env = { ...process.env, USERPROFILE: process.env.CLAWD_TEST_REAL_HOME ?? process.env.USERPROFILE };
  proc = spawn(exe, [
    '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--window-size=1280,1000', `http://127.0.0.1:${appPort}/blank`,
  ], { stdio: 'ignore', env });
  if (!(await up(cdpPort, 15000))) return;
  d = new CDPDriver();
  if (!(await d.connect(cdpPort))) d = null;
}, 30000);

afterAll(async () => {
  await d?.disconnect().catch(() => {});
  if (cdpPort && proc) {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: 5000 }).catch(() => null);
    await b?.newBrowserCDPSession().then(s => s.send('Browser.close')).catch(() => {});
  }
  if (proc && proc.exitCode === null) {
    const exited = new Promise(r => proc!.once('exit', r));
    proc.kill();
    await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);
  }
  for (const s of servers) s.close();
  // The browser's helper processes let go of the profile a moment after it exits.
  for (let i = 0; profile && i < 20; i++) {
    try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await new Promise(r => setTimeout(r, 250)); }
  }
}, 20000);

const cdp = (name: string) => getCdpTools().find(t => t.name === name)!;
const agent = (name: string) => buildUnifiedTools().find(t => t.name === name)!;
const ctx = () => ({ cdp: d }) as never;

async function open(p: string, origin = `http://127.0.0.1:${appPort}`): Promise<Page> {
  const pg = d!.getPage()!;
  await pg.goto(`${origin}${p}`, { waitUntil: 'load' });
  return pg;
}
async function snapshot(args: Record<string, unknown> = {}) {
  const r = await cdp('cdp_snapshot').handler(args, ctx());
  expect(r.isError).toBeFalsy();
  return r.text;
}
/** The ref on the first line that holds `needle`. */
function refOn(text: string, needle: string): string {
  const line = text.split('\n').find(l => l.includes(needle));
  const m = line && /\[(e\d+)\]/.exec(line);
  if (!m) throw new Error(`no line with ${needle} in:\n${text}`);
  return m[1];
}
/** The frame the quiz is in: the page itself, or its iframe. */
const quizFrame = (pg: Page): Frame => pg.frames().find(f => f.url().endsWith('/quiz'))!;

describe('browser snapshot with refs (real browser over CDP)', () => {
  it('a table of unlabeled number fields: row and column, a typed value is read back and is in the DOM', async (t) => {
    if (!d) return t.skip();
    const pg = await open('/quiz');
    const text = await snapshot();
    expect(text).toMatch(/^Browser snapshot #\d+ of "Unit 4 quiz": \d+ elements in 1 frame\. Lines 1-\d+ of \d+\./);
    expect(text).toContain('heading "Question 3"');
    expect(text).toMatch(/spinbutton \[e\d+\] row:"2 m" col:"Centimetres"/);
    const ref = refOn(text, 'row:"5 m"');
    const r = await agent('browser_type').execute({ ref, text: '500' }, ctx());
    expect(r.success).toBe(true);
    expect(r.text).toMatch(/^Set \(read back ✓\) /);
    expect(classifyResult(r.text, false, true)?.outcome).toBe('confirmed');
    expect(await pg.inputValue('#c2')).toBe('500');
  });

  it('an unlabeled select: its question as ctx, its options, and a select by ref is read back', async (t) => {
    if (!d) return t.skip();
    const pg = await open('/quiz');
    const text = await snapshot();
    expect(text).toMatch(/combobox \[e\d+\] ctx:"[^"]*Choose the unit" value:"Select…" options:"Select…\|cm\|m\|km"/);
    expect(text).toMatch(/textbox \[e\d+\] ctx:"[^"]*What is 7 × 6\?" after:"apples"/);
    expect(text).toMatch(/textbox \[e\d+\] ctx:"Type here"/);   // the checkbox's label before it is that checkbox's name, not this field's question
    const r = await cdp('cdp_select_option').handler({ ref: refOn(text, 'Choose the unit'), value: 'cm' }, ctx());
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^Selected \(read back ✓\) "cm"/);
    expect(await pg.inputValue('#unit')).toBe('cm');
  });

  for (const [where, hostPath, crossOrigin] of [['a same-origin iframe', '/same', false], ['a cross-origin (out-of-process) iframe', '/cross', true]] as const) {
    it(`fields inside ${where}: a frame header, and fill, select and check work by ref without frame`, async (t) => {
      if (!d) return t.skip();
      const pg = await open(hostPath);
      await pg.waitForFunction(() => document.querySelector('iframe')?.getBoundingClientRect().height);
      const quiz = quizFrame(pg);
      await quiz.waitForSelector('#agree');
      if (crossOrigin) {
        // A real OOPIF: the browser lists the iframe as its own target.
        const s = await pg.context().newCDPSession(pg);
        const { targetInfos } = await s.send('Target.getTargets') as { targetInfos: Array<{ type: string; url: string }> };
        await s.detach();
        expect(targetInfos.some(ti => ti.type === 'iframe' && ti.url.includes(`localhost:${playerPort}`))).toBe(true);
      }
      const text = await snapshot();
      expect(text).toMatch(/in 2 frames/);
      const header = crossOrigin ? `frame "http://localhost:${playerPort}" title:"Quiz player" (cross-origin)` : `frame "http://127.0.0.1:${appPort}" title:"Quiz player"`;
      expect(text.split('\n')).toContain(header);
      expect(text).toMatch(/\n {4}spinbutton \[e\d+\] row:"2 m" col:"Centimetres"/);   // under the frame header and the table
      const typed = await agent('browser_type').execute({ ref: refOn(text, 'row:"2 m"'), text: '200' }, ctx());
      expect(typed.text).toContain('read back ✓');
      expect(typed.text).toContain(crossOrigin ? `in iframe "http://localhost:${playerPort}"` : `in iframe "http://127.0.0.1:${appPort}"`);
      expect(await quiz.inputValue('#c1')).toBe('200');
      const picked = await cdp('cdp_select_option').handler({ ref: refOn(text, 'Choose the unit'), value: 'km' }, ctx());
      expect(picked.text).toMatch(/^Selected \(read back ✓\)/);
      expect(await quiz.inputValue('#unit')).toBe('km');
      const checked = await cdp('cdp_check').handler({ ref: refOn(text, '"I agree"') }, ctx());
      expect(checked.text).toMatch(/^Toggled \(read back ✓\) "I agree": now checked/);
      expect(await quiz.isChecked('#agree')).toBe(true);
    });
  }

  it('a stale ref is refused at once, nothing done: the element re-rendered, a newer snapshot, a hash change', async (t) => {
    if (!d) return t.skip();
    const pg = await open('/cross');
    await pg.waitForFunction(() => document.querySelector('iframe')?.getBoundingClientRect().height);
    const quiz = quizFrame(pg);
    await quiz.waitForSelector('#c1');
    let text = await snapshot();
    const ref = refOn(text, 'row:"2 m"');
    await quiz.evaluate(() => { document.querySelector('#c1')!.parentElement!.innerHTML = '<input type="number" id="c1">'; });
    const t0 = Date.now();
    const gone = await agent('browser_type').execute({ ref, text: '9' }, ctx());
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(gone.success).toBe(false);
    expect(gone.text).toMatch(new RegExp(`^browser ref ${ref} rejected: the element is gone`));
    const c = classifyResult(gone.text, true, true);
    expect(c).toMatchObject({ code: 'STALE_REF', next: 'browser {"action":"snapshot"}' });
    expect(await quiz.inputValue('#c1')).toBe('');

    text = await snapshot();
    const old = refOn(text, 'row:"5 m"');
    await snapshot();
    const replaced = await cdp('cdp_hover').handler({ ref: old }, ctx());
    expect(replaced.isError).toBe(true);
    expect(replaced.text).toMatch(/rejected: snapshot #\d+ was replaced by #\d+/);

    text = await snapshot();
    const before = refOn(text, 'What is 7');
    await pg.evaluate(() => { location.hash = '#q2'; });
    const moved = await agent('browser_type').execute({ ref: before, text: '42' }, ctx());
    expect(moved.text).toMatch(/rejected: the page navigated/);
    expect(classifyResult(moved.text, true, true)?.code).toBe('STALE_REF');
  });

  it('a password or card value never leaves the page: not in the snapshot, not in a read by ref, not from the out-of-process iframe', async (t) => {
    if (!d) return t.skip();
    for (const p of ['/quiz', '/cross']) {
      const pg = await open(p);
      if (p === '/cross') { await pg.waitForFunction(() => document.querySelector('iframe')?.getBoundingClientRect().height); await quizFrame(pg).waitForSelector('#pw'); }
      const text = await snapshot();
      expect(text).toMatch(/textbox "Password" \[e\d+\] \(filled\)/);
      const cardLine = text.split('\n').find(l => /textbox \[e\d+\].*\(filled\)/.test(l) && !l.includes('Password'));
      expect(cardLine).toBeDefined();
      const reads = await Promise.all([refOn(text, '"Password"'), /\[(e\d+)\]/.exec(cardLine!)![1]].map(ref => cdp('cdp_read_text').handler({ ref }, ctx())));
      for (const r of reads) expect(r.text).toContain('(filled, value withheld)');
      const all = [text, ...reads.map(r => r.text)].join('\n');
      expect(all).not.toContain('hunter2-secret');
      expect(all).not.toContain('4111-secret');
    }
  });

  it('div options under a question are a group with it as ctx; a click by ref lands; check twice is idempotent', async (t) => {
    if (!d) return t.skip();
    const pg = await open('/quiz');
    const text = await snapshot();
    expect(text).toMatch(/group \[e\d+\] ctx:"[^"]*Which is a prime number\?"\n {2}clickable "A\. 9" \[e\d+\]\n {2}clickable "B\. 7" \[e\d+\]/);
    const r = await agent('browser_click').execute({ ref: refOn(text, '"B. 7"') }, ctx());
    expect(r.text).toMatch(/^Clicked e\d+ clickable "B\. 7" \(browser\)/);
    expect(await pg.evaluate(() => document.body.dataset.picked)).toBe('B. 7');
    const agree = refOn(text, '"I agree"');
    expect((await cdp('cdp_check').handler({ ref: agree }, ctx())).text).toMatch(/^Toggled \(read back ✓\) "I agree": now checked/);
    const again = await cdp('cdp_check').handler({ ref: agree }, ctx());
    expect(again.text).toMatch(/^Set \(read back ✓\) "I agree": already checked, nothing clicked/);
    expect(classifyResult(again.text, false, true)?.outcome).toBe('confirmed');
    expect((await cdp('cdp_check').handler({ ref: agree, checked: false }, ctx())).text).toMatch(/now unchecked/);
  });

  it('press by ref into a field of the out-of-process iframe fires the key there', async (t) => {
    if (!d) return t.skip();
    const pg = await open('/cross');
    await pg.waitForFunction(() => document.querySelector('iframe')?.getBoundingClientRect().height);
    const quiz = quizFrame(pg);
    await quiz.waitForSelector('#k');
    const text = await snapshot();
    const r = await cdp('cdp_press_key').handler({ ref: refOn(text, 'Type here'), key: 'Enter' }, ctx());
    expect(r.isError).toBeFalsy();
    expect(await quiz.evaluate(() => document.body.dataset.key)).toBe('Enter');
  });

  it('a card <select> and a one-time-code editable field show filled only: not their value, options or text, nor in a read by ref', async (t) => {
    if (!d) return t.skip();
    await open('/more');
    const text = await snapshot();
    expect(text).toMatch(/combobox "Exp month" \[e\d+\] \(filled\)/);
    expect(text).toMatch(/combobox "Exp year" \[e\d+\] \(filled\)/);
    expect(text).toMatch(/textbox "Code" \[e\d+\] \(filled\)/);
    const reads = await Promise.all(['"Exp month"', '"Exp year"', '"Code"'].map(n => cdp('cdp_read_text').handler({ ref: refOn(text, n) }, ctx())));
    for (const r of reads) expect(r.text).toContain('(filled, value withheld)');
    const all = [text, ...reads.map(r => r.text)].join('\n');
    for (const secret of ['07', '2029', '839201', 'options:']) expect(all).not.toContain(secret);
  });

  it('fields that share a name get their question as context, so part a and part b differ', async (t) => {
    if (!d) return t.skip();
    const pg = await open('/more');
    const text = await snapshot();
    expect(text).toMatch(/textbox "Answer" \[e\d+\] ctx:"a\) 3\+4 ="/);
    expect(text).toMatch(/textbox "Answer" \[e\d+\] ctx:"b\) 5\+6 ="/);
    const r = await agent('browser_type').execute({ ref: refOn(text, 'ctx:"b) 5+6 ="'), text: '11' }, ctx());
    expect(r.text).toContain('read back ✓');
    expect(await pg.inputValue('#a2')).toBe('11');
    expect(await pg.inputValue('#a1')).toBe('');
  });

  it('a player iframe that moves on by pushState makes its refs stale; one that only rewrites its options is named by its text now', async (t) => {
    if (!d) return t.skip();
    const pg = await open('/cross-player');
    await pg.waitForFunction(() => document.querySelector('iframe')?.getBoundingClientRect().height);
    const player = () => pg.frames().find(f => f.url().includes('/player'))!;
    await player().waitForSelector('button');
    let text = await snapshot();
    let four = refOn(text, 'clickable "4"');
    expect((await agent('browser_click').execute({ ref: refOn(text, 'button "Next"') }, ctx())).success).toBe(true);
    expect(player().url()).toMatch(/#q2$/);
    const moved = await agent('browser_click').execute({ ref: four }, ctx());
    expect(moved.success).toBe(false);
    expect(moved.text).toMatch(new RegExp(`^browser ref ${four} rejected: its iframe navigated since the snapshot`));
    expect(classifyResult(moved.text, true, true)).toMatchObject({ code: 'STALE_REF', next: 'browser {"action":"snapshot"}' });
    expect(await player().evaluate(() => document.body.dataset.picked)).toBeUndefined();

    await open('/cross-player');
    await pg.waitForFunction(() => document.querySelector('iframe')?.getBoundingClientRect().height);
    await player().waitForSelector('button');
    text = await snapshot();
    four = refOn(text, 'clickable "4"');
    await agent('browser_click').execute({ ref: refOn(text, 'button "Rewrite"') }, ctx());
    const r = await agent('browser_click').execute({ ref: four }, ctx());
    expect(r.text).toMatch(new RegExp(`^Clicked ${four} clickable "9" \\(the snapshot said "4"\\) \\(browser\\)`));
    expect(await player().evaluate(() => document.body.dataset.picked)).toBe('9');
  });

  it('paging and scope slice the snapshot: its refs stay valid', async (t) => {
    if (!d) return t.skip();
    const pg = await open('/quiz');
    const first = await snapshot({ limit: 3 });
    expect(first).toMatch(/Lines 1-3 of \d+\./);
    expect(first).toMatch(/More: browser \{"action":"snapshot","offset":3\}/);
    const id = /snapshot #(\d+)/.exec(first)![1];
    const next = await snapshot({ offset: 3, limit: 3 });
    expect(next).toContain(`snapshot #${id} `);
    expect(next).toMatch(/Lines 4-6 of/);
    const table = refOn(next + first, 'table [');
    const scoped = await snapshot({ ref: table });
    expect(scoped).toMatch(new RegExp(`under ${table}\\.`));
    expect(scoped).toMatch(/\n {2}spinbutton \[e\d+\] row:"2 m"/);
    // The first page's refs still act.
    const typed = await agent('browser_type').execute({ ref: refOn(scoped, 'row:"2 m"'), text: '2' }, ctx());
    expect(typed.text).toContain('read back ✓');
    expect(await pg.inputValue('#c1')).toBe('2');
  });
});
