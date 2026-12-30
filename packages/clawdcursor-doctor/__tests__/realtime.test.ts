import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describeRealtime, describeWake, realtimeStep, type CliStatus, type RealtimeApi } from '../src/realtime';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-doctor-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const file = () => path.join(dir, 'realtime.json');
const status = (id: 'claude' | 'codex', o: Partial<CliStatus> = {}): CliStatus => ({ id, exe: `/bin/${id}`, version: '1', signedIn: true, detail: null, fix: null, ...o });
/** On a key instead of a plan, as the add-on would say it. */
const onKey = (id: 'claude' | 'codex') => status(id, { detail: 'api_key' });
const keyUse = (c: CliStatus) => (c.detail === 'api_key' ? 'SOME_KEY from the environment' : null);
const api: RealtimeApi = {
  detectClaude: async () => status('claude'),
  detectCodex: async () => status('codex'),
  keyUse,
  onPlan: c => !!c.exe && c.signedIn !== false && !keyUse(c),
  signIn: async () => { throw new Error('not asked to sign in'); },
  codexModels: async () => [{ alias: 'gpt-best', label: 'GPT Best', hint: 'Most capable.' }, { alias: 'gpt-fast', label: 'GPT Fast' }],
  readRealtimeConfig: d => { try { return JSON.parse(fs.readFileSync(path.join(d, 'realtime.json'), 'utf8')); } catch { return {}; } },
  realtimeConfigPath: d => path.join(d, 'realtime.json'),
  modelLabel: m => ({ sonnet: 'Sonnet 5.5', opus: 'Opus 5.5', haiku: 'Haiku 5.5' } as Record<string, string>)[m] ?? m,
  CLAUDE_MODELS: [{ alias: 'sonnet', label: 'Sonnet 5.5' }, { alias: 'opus', label: 'Opus 5.5' }, { alias: 'haiku', label: 'Haiku 5.5' }],
};
function io(answers: string[], isTTY = true) {
  const lines: string[] = []; const asked: string[] = [];
  return { lines, asked, io: { isTTY, out: (l: string) => lines.push(l), ask: async (q: string) => { asked.push(q); return answers.shift() ?? ''; } } };
}

describe('realtime step of doctor', () => {
  it('shows the default when nothing is saved', () => {
    expect(describeRealtime(api, dir)).toMatch(/not chosen: Claude Code when it is installed/);
  });
  it('without a terminal it only shows the current choice and how to change it, and asks and saves nothing', async () => {
    const t = io([], false);
    await realtimeStep(api, dir, t.io);
    expect(t.lines.join('\n')).toMatch(/Realtime \(clawdcursor realtime\): not chosen/);
    expect(t.lines.join('\n')).toMatch(/Change it in a terminal with `clawdcursor doctor`/);
    expect(t.asked).toEqual([]);
    expect(fs.existsSync(file())).toBe(false);
  });
  it('answering no keeps what is saved', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude', model: 'opus' }));
    const t = io(['']);
    await realtimeStep(api, dir, t.io);
    expect(t.lines.join('\n')).toMatch(/Claude Code, Opus 5\.5/);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude', model: 'opus' });
  });
  it('Claude with Sonnet 5.5, Opus 5.5 or Haiku 5.5 saves the alias', async () => {
    for (const [pick, alias] of [['2', 'sonnet'], ['3', 'opus'], ['4', 'haiku']]) {
      await realtimeStep(api, dir, io(['y', '1', pick]).io);
      expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude', model: alias });
    }
  });
  it('Claude Code\'s own default saves no model', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude', model: 'opus' }));
    const t = io(['y', '1', '1']);
    await realtimeStep(api, dir, t.io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude' });
    expect(t.lines.join('\n')).toMatch(/Saved: Claude Code, its default model/);
  });
  it('Codex: its own default on Enter, or one of the models it offers', async () => {
    const t = io(['y', '2', '']);
    await realtimeStep(api, dir, t.io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'codex' });
    expect(t.lines).toEqual(expect.arrayContaining(["    1) Codex's own default", '    2) GPT Best  Most capable.', '    3) GPT Fast']));
    await realtimeStep(api, dir, io(['y', '2', '3']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'codex', model: 'gpt-fast' });
  });
  it('a listed model typed by its name, in any case, is that model', async () => {
    for (const [agent, typed, model] of [['1', 'Opus', 'opus'], ['1', 'sonnet 5.5', 'sonnet'], ['2', 'gpt best', 'gpt-best']]) {
      await realtimeStep(api, dir, io(['y', agent, typed]).io);
      expect(JSON.parse(fs.readFileSync(file(), 'utf8')).model).toBe(model);
    }
  });
  it('Codex that cannot list its models still takes its default or a typed name', async () => {
    await realtimeStep({ ...api, codexModels: async () => [] }, dir, io(['y', '2', 'gpt-new']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'codex', model: 'gpt-new' });
  });
  it('any other model is typed by name, and Enter keeps it the next time; a flag or a sentence is not a name', async () => {
    await realtimeStep(api, dir, io(['y', '1', 'claude-next-1[1m]']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude', model: 'claude-next-1[1m]' });
    const t = io(['y', '', '']);
    await realtimeStep(api, dir, t.io);
    expect(t.asked.at(-1)).toContain('[claude-next-1[1m]]');
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude', model: 'claude-next-1[1m]' });
    for (const bad of ['--dangerously-skip-permissions', 'the fast one', '-1', 'a"b', 'y', 'No', '0', '9']) {
      const b = io(['y', '1', bad]);
      await realtimeStep(api, dir, b.io);
      expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude', model: 'claude-next-1[1m]' });   // the one in use is kept
      expect(b.lines.join('\n')).toMatch(/not one of its models: keeping claude-next-1/);
    }
  });
  it('Enter keeps the current agent and model as the defaults', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude', model: 'haiku' }));
    await realtimeStep(api, dir, io(['y', '', '']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude', model: 'haiku' });
  });
  it('an out-of-range model number with nothing saved means the default', async () => {
    await realtimeStep(api, dir, io(['y', '1', '9']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude' });
  });
});

describe('connecting an agent from doctor', () => {
  const read = () => JSON.parse(fs.readFileSync(file(), 'utf8'));
  it('the agent by its number or its name; any other answer changes nothing', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude', model: 'opus' }));
    for (const bad of ['n', 'q', '3', '2.', 'gemini']) {
      const t = io(['y', bad, '3']);
      await realtimeStep(api, dir, t.io);
      expect(t.asked).toHaveLength(2);
      expect(t.lines.at(-1)).toBe('  That is not 1 or 2. Nothing was changed.');
      expect(read()).toEqual({ agent: 'claude', model: 'opus' });
    }
    await realtimeStep(api, dir, io(['y', 'codex', '']).io);
    expect(read()).toEqual({ agent: 'codex' });
    await realtimeStep(api, dir, io(['y', 'Claude Code', '3']).io);
    expect(read()).toEqual({ agent: 'claude', model: 'opus' });
  });
  it('nothing chosen and Claude Code not installed: Codex is the one to set up, signed out or on a key', async () => {
    for (const codex of [status('codex', { signedIn: false }), onKey('codex')]) {
      const t = io(['n']);
      await realtimeStep({ ...api, detectClaude: async () => status('claude', { exe: null, signedIn: null }), detectCodex: async () => codex }, dir, t.io);
      expect(t.asked).toEqual(['Codex is not ready for realtime. Set it up now? [Y/n] ']);
    }
  });
  it('shows both agents and how each is signed in', async () => {
    const t = io(['']);
    await realtimeStep({ ...api, detectClaude: async () => status('claude', { signedIn: false }), detectCodex: async () => status('codex', { detail: 'Logged in using ChatGPT' }) }, dir, t.io);
    expect(t.lines).toContain('  1) Claude Code: not signed in');
    expect(t.lines).toContain('  2) Codex: ready, signed in (Logged in using ChatGPT)');
  });
  it('the agent in use is ready: asked whether to change, and Enter leaves it', async () => {
    const t = io(['']);
    await realtimeStep(api, dir, t.io);
    expect(t.asked).toEqual(['Change the agent or model? [y/N] ']);
    expect(fs.existsSync(file())).toBe(false);
  });
  it('the agent in use is on an API key: Enter all the way signs in to it and keeps the model', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude', model: 'opus', mic: 'USB Mic' }));
    const signedIn: string[] = [];
    const t = io(['', '', '', '']);
    await realtimeStep({ ...api, detectClaude: async () => onKey('claude'), signIn: async c => { signedIn.push(c.id); return status('claude'); } }, dir, t.io);
    expect(t.asked[0]).toBe('Claude Code is not ready for realtime. Set it up now? [Y/n] ');
    expect(t.lines).toContain('  1) Claude Code: not signed in to a plan (it would run on SOME_KEY from the environment, billed per request)');
    expect(signedIn).toEqual(['claude']);
    expect(t.lines).toContain('  Signed in to Claude Code.');
    expect(read()).toEqual({ agent: 'claude', model: 'opus', mic: 'USB Mic' });
  });
  it('no to the sign-in, or one that did not finish: the choice is still saved, and the second is said', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude' }));
    const signedOut = { ...api, detectClaude: async () => status('claude', { signedIn: false }) };
    await realtimeStep(signedOut, dir, io(['', '1', 'n', '3']).io);
    expect(read()).toEqual({ agent: 'claude', model: 'opus' });
    const t = io(['', '1', 'y', '4']);
    await realtimeStep({ ...signedOut, signIn: async c => c }, dir, t.io);
    expect(t.lines.join('\n')).toMatch(/did not finish\. Your choice is still saved/);
    expect(read()).toEqual({ agent: 'claude', model: 'haiku' });
  });
  it('switching to one that is ready asks for no sign-in', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude', model: 'opus' }));
    const t = io(['', '2', '']);
    await realtimeStep({ ...api, detectClaude: async () => onKey('claude') }, dir, t.io);
    expect(t.asked).toHaveLength(3);
    expect(read()).toEqual({ agent: 'codex' });
  });
  it('one that is not installed: says how to install it and changes nothing', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude', model: 'opus' }));
    const t = io(['y', '2']);
    await realtimeStep({ ...api, detectCodex: async () => status('codex', { exe: null, signedIn: null, fix: 'Codex is not installed: install it.' }) }, dir, t.io);
    expect(t.lines.at(-1)).toMatch(/Codex is not installed: install it\. .*Nothing was changed\./);
    expect(read()).toEqual({ agent: 'claude', model: 'opus' });
  });
  it('nothing chosen yet, and only Codex is ready: Codex is the default, as realtime itself would take it', async () => {
    const t = io(['y', '', '']);
    await realtimeStep({ ...api, detectClaude: async () => status('claude', { signedIn: false }) }, dir, t.io);
    expect(t.asked[0]).toBe('Change the agent or model? [y/N] ');
    expect(read()).toEqual({ agent: 'codex' });
  });
});

describe('doctor reports the wake word', () => {
  const withStatus = (s: { ok: boolean; ms: number } | null): RealtimeApi => ({ ...api, readWakeStatus: () => s, WAKE_MAX_DECODE_MS: 700 });
  it('on: the timing it was allowed on', () => expect(describeWake(withStatus({ ok: true, ms: 310 }), dir)).toBe('on (2 s of speech decoded in 310 ms, limit 700 ms)'));
  it('off: too slow, with the timing, and what to do', () => expect(describeWake(withStatus({ ok: false, ms: 1500 }), dir)).toMatch(/^off: this PC is too slow for it \(2 s of speech took 1500 ms to decode, limit 700 ms\); tap the hotkey/));
  it('never run yet: says when it is checked', () => expect(describeWake(withStatus(null), dir)).toMatch(/not checked yet/));
  it('an older add-on without the status: nothing is said', () => expect(describeWake(api, dir)).toBeNull());
  it('it is a line of the realtime step', async () => {
    const t = io([], false);
    await realtimeStep(withStatus({ ok: false, ms: 1500 }), dir, t.io);
    expect(t.lines.join('\n')).toMatch(/Wake word \("hey realtime"\): off: this PC is too slow/);
  });
});

describe('changing the model keeps the pill menu\'s settings', () => {
  it('every other key survives, including one this step does not know', async () => {
    const saved = { hotkey: 'Ctrl+Win', agent: 'claude', model: 'opus', wake: false, mic: 'USB Mic', speech: 'small', speechAuto: 'tiny', future: { a: 1 } };
    fs.writeFileSync(file(), JSON.stringify(saved));
    await realtimeStep(api, dir, io(['y', '1', '4']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ ...saved, model: 'haiku' });
  });
  it('choosing the default model removes only model; switching to Codex keeps the rest', async () => {
    const saved = { agent: 'claude', model: 'opus', wake: false, mic: 'USB Mic' };
    fs.writeFileSync(file(), JSON.stringify(saved));
    await realtimeStep(api, dir, io(['y', '1', '1']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude', wake: false, mic: 'USB Mic' });
    await realtimeStep(api, dir, io(['y', '2', '']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'codex', wake: false, mic: 'USB Mic' });
  });
});
