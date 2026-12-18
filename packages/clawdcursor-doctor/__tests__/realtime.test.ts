import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describeRealtime, describeWake, realtimeStep, type RealtimeApi } from '../src/realtime';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-doctor-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const file = () => path.join(dir, 'realtime.json');
const api: RealtimeApi = {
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
    expect(t.lines.join('\n')).toMatch(/clawdcursor doctor --setup/);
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
  it('Codex saves the agent only (its default model) and asks no model', async () => {
    const t = io(['y', '2']);
    await realtimeStep(api, dir, t.io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'codex' });
    expect(t.asked.length).toBe(2);
  });
  it('Enter keeps the current agent and model as the defaults', async () => {
    fs.writeFileSync(file(), JSON.stringify({ agent: 'claude', model: 'haiku' }));
    await realtimeStep(api, dir, io(['y', '', '']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude', model: 'haiku' });
  });
  it('an out-of-range model number means the default', async () => {
    await realtimeStep(api, dir, io(['y', '1', '9']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'claude' });
  });
});

describe('doctor reports the wake word', () => {
  const withStatus = (s: { ok: boolean; ms: number } | null): RealtimeApi => ({ ...api, readWakeStatus: () => s, WAKE_MAX_DECODE_MS: 700 });
  it('on: the timing it was allowed on', () => expect(describeWake(withStatus({ ok: true, ms: 310 }), dir)).toBe('on (2.5 s of speech decoded in 310 ms, limit 700 ms)'));
  it('off: too slow, with the timing, and what to do', () => expect(describeWake(withStatus({ ok: false, ms: 1500 }), dir)).toMatch(/^off: this PC is too slow for it \(2.5 s of speech took 1500 ms to decode, limit 700 ms\); tap the hotkey/));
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
    await realtimeStep(api, dir, io(['y', '2']).io);
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ agent: 'codex', wake: false, mic: 'USB Mic' });
  });
});
