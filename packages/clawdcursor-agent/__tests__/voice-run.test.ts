import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { CliStatus } from '../src/detect';
import type { VoiceAgent } from '../src/voice/agent';
import { readTyped, realtimeEntry, runVoice, wakeTraceWriter, type VoiceDeps } from '../src/voice/run';
import { PassThrough } from 'stream';
import { VOICE_PACKAGES, depsDir, type SetupDeps } from '../src/voice/setup';
import { TAP_MS } from '../src/voice/session';
import { readWakeStatus } from '../src/voice/wake';
import { readRealtimeConfig, writeRealtimeConfig, type RealtimeConfig } from '../src/voice/config';
import type { Link } from '../src/voice/link';
import { modelPaths } from '../src/voice/models';

const ctx = (dataDir: string) => ({ coreVersion: '2.5.0', coreEntry: '/c/cli.js', node: 'node', dataDir });
const cli = (id: 'claude' | 'codex', ok = true): CliStatus => ok
  ? { id, exe: `/bin/${id}`, version: '1', signedIn: true, detail: null, fix: null }
  : { id, exe: null, version: null, signedIn: null, detail: null, fix: `${id} missing` };

function rig(o: { platform?: string; arch?: string; claude?: boolean; codex?: boolean; ready?: boolean; isTTY?: boolean; model?: Promise<{ transcribe(s: Float32Array): Promise<string> }>; server?: Promise<unknown>; hold?: boolean; warm?: () => Promise<{ ok: boolean; note?: string }> } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-run-'));
  if (o.ready !== false) {
    for (const [p, v] of Object.entries(VOICE_PACKAGES)) {
      const dir = path.join(depsDir(dataDir), 'node_modules', p);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: p, version: v }));
    }
    const m = modelPaths(dataDir);
    fs.mkdirSync(path.dirname(m.encoder), { recursive: true });
    for (const f of [m.encoder, m.decoder, m.joiner, m.tokens]) fs.writeFileSync(f, 'x');
  }
  const lines: string[] = [];
  const events: string[] = [];
  const setup: SetupDeps = {
    isTTY: o.isTTY ?? false, dataDir, platform: o.platform ?? 'win32', arch: o.arch ?? 'x64', out: l => lines.push(l),
    ask: async () => false, npm: async () => 1, fetch: (async () => { throw new Error('no network'); }) as never,
  };
  const sent: string[] = [];
  const agent: VoiceAgent = { followUps: true, ...(o.warm ? { warm: () => { events.push('agent warm'); return o.warm!(); } } : {}), send: async (t: string) => { sent.push(t); return { ok: true, text: 'ok' }; }, abort() { events.push('agent abort'); }, close: () => events.push('agent closed') };
  let quit: () => void = () => {};
  const keys: { onKey: (e: string) => void; onChunk: ((s: Float32Array) => void) | null } = { onKey: () => {}, onChunk: null };
  const load = vi.fn((_d: string, hotkey: string) => {
    events.push(`load ${hotkey}`);
    return { hook: { start: (cb: (e: string) => void) => { keys.onKey = cb; events.push('hook start'); }, stop: () => events.push('hook stop') },
      newMic: () => ({ start(cb: (s: Float32Array) => void) { keys.onChunk = cb; }, stop() {} }), recognizer: o.model ?? Promise.resolve({ transcribe: async () => '' }) };
  });
  const closed = { bridge: 0 };
  let death: (e: Error) => void = () => {};
  const bridge = { url: 'http://127.0.0.1:1/mcp', token: 't', caller: { call: async () => ({ ok: true, text: '' }) }, certainty: { reset() {}, describe: () => '' }, onDeath: (fn: (e: Error) => void) => { death = fn; }, close: async () => { closed.bridge++; events.push('bridge closed'); } };
  const callsMade: [string, unknown][] = [];
  bridge.caller.call = async (t: string, a: unknown) => { callsMade.push([t, a]); return { ok: true, text: 'x' }; };
  const startServer = vi.fn(async (_c: unknown, _runId: string) => { events.push('server'); await o.server; return bridge; });
  const newAgent = vi.fn((which: string) => { events.push(`agent ${which}`); return agent; });
  const deps: Partial<VoiceDeps> = {
    setup,
    detect: { claude: async () => cli('claude', o.claude ?? true), codex: async () => cli('codex', o.codex ?? false) },
    codexModels: async () => [],
    load: load as never, newAgent: newAgent as never, startServer: startServer as never,
    wakeProbe: false, locale: () => 'de-DE', downloadSpeech: async () => { throw new Error('a test must not download'); }, stopped: () => false, resume: async () => true, watchStop: () => () => {}, typedInput: () => null,
    untilQuit: shutdown => new Promise(resolve => { quit = () => { shutdown(); resolve(); }; if (!o.hold) setImmediate(() => quit()); }),
  };
  return { die: (e: Error) => death(e), dataDir, lines, events, deps, load, newAgent, startServer, bridge, closed, sent, keys, callsMade, quit: () => quit(), cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

describe('clawdcursor realtime', () => {
  it('prints one ready line with the hotkey, runs until quit, and releases hook and agent', async () => {
    const r = rig();
    r.deps.wakeProbe = async () => ({ ok: true, ms: 100, at: '' });
    const res = await runVoice({}, ctx(r.dataDir), r.deps);
    expect(res.exitCode).toBe(0);
    const ready = r.lines.filter(l => l.startsWith('Ready'));
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatch(/tap Ctrl\+Win to talk hands-free, or hold it to talk and release to send, or say 'hey realtime'/);
    expect(ready[0]).toMatch(/Ctrl\+C to quit/);
    expect(r.events).toEqual(['server', 'load ctrl+meta', 'hook start', 'agent claude', 'hook stop', 'agent closed', 'bridge closed']);
    r.cleanup();
  });
  it('Ready needs only the hook and the microphone: it is printed while the model, the server and the agent are still loading', async () => {
    let model!: (r: { transcribe(s: Float32Array): Promise<string> }) => void;
    let server!: () => void;
    const r = rig({ hold: true, model: new Promise(res => { model = res; }), server: new Promise<void>(res => { server = res; }), warm: () => new Promise(() => {}) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => {
      expect(r.lines.filter(l => l.startsWith('Ready'))).toHaveLength(1);
      expect(r.lines.find(l => l.startsWith('Ready'))).not.toMatch(/loading|starting/i);
      expect(r.events).toEqual(['server', 'load ctrl+meta', 'hook start']);   // the server process is spawned first; no agent yet
    }, { timeout: 2000, interval: 5 });
    model({ transcribe: async () => '' }); server();
    await vi.waitFor(() => {
      expect(r.events).toContain('agent claude');
    }, { timeout: 2000, interval: 5 });
    r.quit();
    expect((await done).exitCode).toBe(0);
    r.cleanup();
  });
  const speak = async (r: ReturnType<typeof rig>) => {
    r.keys.onKey('down'); r.keys.onChunk!(new Float32Array(16000).fill(0.1)); await new Promise(res => setTimeout(res, TAP_MS + 20)); r.keys.onKey('up');
    await new Promise(res => setTimeout(res, 400));
  };
  it('a recording that ends before the model is loaded waits (saying so once), then is transcribed', async () => {
    let model!: (r: { transcribe(s: Float32Array): Promise<string> }) => void;
    const r = rig({ hold: true, model: new Promise(res => { model = res; }) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    await speak(r);
    expect(r.lines.filter(l => l === 'Still loading the speech model ...')).toHaveLength(1);
    expect(r.lines.some(l => l.startsWith('You:'))).toBe(false);
    model({ transcribe: async () => 'draw a clock' });
    await vi.waitFor(() => {
      expect(r.lines.some(l => /^You: draw a clock/.test(l))).toBe(true);
      expect(r.sent).toEqual(['draw a clock']);
    }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });
  it('a transcript waits for the server and the agent, saying so once; the order of requests is kept', async () => {
    const texts = ['draw a clock', 'write a poem'];
    let server!: () => void;
    const r = rig({ hold: true, model: Promise.resolve({ transcribe: async (s: Float32Array) => (s.length === 8000 ? '' : texts.shift() ?? '') }), server: new Promise<void>(res => { server = res; }) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    await speak(r); await speak(r);
    expect(r.lines.filter(l => l === 'Still starting clawdcursor ...')).toHaveLength(1);
    expect(r.sent).toEqual([]);
    server();
    await vi.waitFor(() => {
      expect(r.sent).toEqual(['draw a clock', 'write a poem']);
    }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });
  describe('typed in the terminal', () => {
    it('a line typed in the terminal reaches the agent, and the Ready line says it can be typed', async () => {
      const r = rig({ hold: true });
      let typed: ((l: string) => void) | null = null;
      let stopped = 0;
      r.deps.typedInput = cb => { typed = cb; return () => { stopped++; }; };
      const done = runVoice({}, ctx(r.dataDir), r.deps);
      await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
      expect(r.lines.find(l => l.startsWith('Ready'))).toContain(', or type here.');
      typed!('summarize my inbox');
      await vi.waitFor(() => expect(r.sent).toEqual(['summarize my inbox']));
      r.quit(); await done; r.cleanup();
      expect(stopped).toBe(1);
    });
    it('with no terminal to type in, the Ready line does not offer it', async () => {
      const r = rig({ hold: true });
      const done = runVoice({}, ctx(r.dataDir), r.deps);
      await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
      expect(r.lines.find(l => l.startsWith('Ready'))).not.toContain('type here');
      r.quit(); await done; r.cleanup();
    });
    it('readTyped reads lines only from a terminal', async () => {
      const piped = Object.assign(new PassThrough(), { isTTY: false }) as unknown as NodeJS.ReadStream;
      expect(readTyped(() => {}, piped)).toBeNull();
      const tty = Object.assign(new PassThrough(), { isTTY: true }) as unknown as NodeJS.ReadStream & PassThrough;
      const got: string[] = [];
      const stop = readTyped(l => got.push(l), tty)!;
      tty.write('open notepad\nwrite a poem\n');
      await vi.waitFor(() => expect(got).toEqual(['open notepad', 'write a poem']));
      stop();
    });
  });
  describe('the local test feed', () => {
    const withFeed = async (on: boolean) => {
      const r = rig({ hold: true });
      let feed: ((l: string) => void) | null = null;
      const watch = vi.fn((_f: string, cb: (l: string) => void) => { feed = cb; return () => {}; });
      r.deps.watchFeed = watch as never;
      if (on) process.env.CLAWD_REALTIME_TEST_FEED = 'C:/tmp/feed.txt'; else delete process.env.CLAWD_REALTIME_TEST_FEED;
      const done = runVoice({}, ctx(r.dataDir), r.deps);
      await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
      return { r, watch, say: (l: string) => feed!(l), done };
    };
    it('an appended line reaches the agent like a tapped utterance', async () => {
      const t = await withFeed(true);
      expect(t.watch).toHaveBeenCalledWith('C:/tmp/feed.txt', expect.any(Function));
      t.say('please summarize my inbox for today');
      await vi.waitFor(() => expect(t.r.sent).toEqual(['please summarize my inbox for today']));
      expect(t.r.lines).toContain('You: please summarize my inbox for today');
      delete process.env.CLAWD_REALTIME_TEST_FEED;
      t.r.quit(); await t.done; t.r.cleanup();
    });
    it('"open paint" still runs as an instant command', async () => {
      const t = await withFeed(true);
      t.say('open paint');
      await vi.waitFor(() => expect(t.r.callsMade[0]).toEqual(['window', { action: 'open_app', name: 'paint' }]));
      expect(t.r.sent).toEqual([]);
      delete process.env.CLAWD_REALTIME_TEST_FEED;
      t.r.quit(); await t.done; t.r.cleanup();
    });
    it('with the variable unset, no watcher is started', async () => {
      const t = await withFeed(false);
      expect(t.watch).not.toHaveBeenCalled();
      t.r.quit(); await t.done; t.r.cleanup();
    });
  });

  it('an instant command needs only the server, not the agent', async () => {
    const r = rig({ hold: true, model: Promise.resolve({ transcribe: async () => 'open paint' }), warm: () => new Promise(() => {}) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    await speak(r);
    await vi.waitFor(() => {
      expect(r.callsMade).toEqual([['window', { action: 'open_app', name: 'paint' }]]);
    }, { timeout: 2000, interval: 5 });
    expect(r.sent).toEqual([]);
    await vi.waitFor(() => {
      expect(r.lines.some(l => /\(instant\): Opened Paint\./.test(l))).toBe(true);
    }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });
  it('an instant command waits for a server that is not up yet', async () => {
    let server!: () => void;
    const r = rig({ hold: true, model: Promise.resolve({ transcribe: async () => 'scroll down' }), server: new Promise<void>(res => { server = res; }) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    await speak(r);
    expect(r.lines).toContain('Still starting clawdcursor ...');
    expect(r.callsMade).toEqual([]);
    server();
    await vi.waitFor(() => {
      expect(r.callsMade).toEqual([['computer', { action: 'scroll', direction: 'down' }]]);
    }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });
  it('an agent that cannot start, after Ready: the reason, exit 1, everything closed', async () => {
    const r = rig({ hold: true, warm: async () => ({ ok: false, note: 'claude exited' }) });
    const code = (await runVoice({}, ctx(r.dataDir), r.deps)).exitCode;
    expect(code).toBe(1);
    expect(r.lines.findIndex(l => l.startsWith('Ready'))).toBeGreaterThanOrEqual(0);
    expect(r.lines.join('\n')).toMatch(/Could not start claude: claude exited/);
    expect(r.events).toContain('hook stop');
    expect(r.closed.bridge).toBe(1);
    r.cleanup();
  });
  it('a model that fails to load, after Ready: the reason, exit 1; what was said meanwhile is discarded', async () => {
    let fail!: (e: Error) => void;
    const r = rig({ hold: true, model: new Promise((_, rej) => { fail = rej; }) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    r.keys.onKey('down'); r.keys.onChunk!(new Float32Array(16000).fill(0.1));   // still holding
    fail(new Error('boom'));
    expect((await done).exitCode).toBe(1);
    expect(r.lines.join('\n')).toMatch(/Could not load the speech model: boom/);
    expect(r.lines).toContain('What you said meanwhile was discarded.');
    expect(r.closed.bridge).toBe(1);
    r.cleanup();
  });
  it('a server that cannot start, after Ready: the reason, exit 1', async () => {
    const r = rig({ hold: true });
    r.deps.startServer = (async () => { throw new Error('spawn failed'); }) as never;
    const res = await runVoice({}, ctx(r.dataDir), r.deps);
    expect(res.exitCode).toBe(1);
    expect(r.lines.join('\n')).toMatch(/clawdcursor did not start: spawn failed/);
    expect(r.events).toContain('hook stop');
    expect(r.newAgent).not.toHaveBeenCalled();
    r.cleanup();
  });
  it('--hotkey is used; the macOS default is Ctrl+Cmd', async () => {
    const a = rig();
    await runVoice({ hotkey: 'Ctrl+Shift+F9' }, ctx(a.dataDir), a.deps);
    expect(a.lines.find(l => l.startsWith('Ready'))).toMatch(/tap Ctrl\+Shift\+F9/);
    const b = rig({ platform: 'darwin', arch: 'arm64' });
    await runVoice({}, ctx(b.dataDir), b.deps);
    expect(b.lines.find(l => l.startsWith('Ready'))).toMatch(/tap Ctrl\+Cmd/);
    a.cleanup(); b.cleanup();
  });
  it('a bad hotkey fails before anything is detected, installed or loaded', async () => {
    const r = rig();
    expect((await runVoice({ hotkey: 'Space' }, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
    expect(r.lines.join('\n')).toMatch(/no modifier/);
    expect(r.load).not.toHaveBeenCalled();
    r.cleanup();
  });
  it('uses Codex when it is the only agent; says one run per request', async () => {
    const r = rig({ claude: false, codex: true });
    await runVoice({}, ctx(r.dataDir), r.deps);
    expect(r.newAgent.mock.calls[0][0]).toBe('codex');
    r.cleanup();
  });
  it('--agent codex with both installed picks Codex; with neither installed fails before downloading anything', async () => {
    const a = rig({ codex: true });
    await runVoice({ agent: 'codex' }, ctx(a.dataDir), a.deps);
    expect(a.newAgent.mock.calls[0][0]).toBe('codex');
    const b = rig({ claude: false, codex: false, ready: false });
    expect((await runVoice({ yes: true }, ctx(b.dataDir), b.deps)).exitCode).toBe(1);
    expect(b.lines.join('\n')).toMatch(/claude missing.*codex missing/);
    expect(b.load).not.toHaveBeenCalled();
    a.cleanup(); b.cleanup();
  });
  it('on an unsupported machine it says so first', async () => {
    const r = rig({ platform: 'darwin', arch: 'x64' });
    expect((await runVoice({}, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
    expect(r.lines.join('\n')).toMatch(/darwin-x64/);
    r.cleanup();
  });
  it('without the packages or models and no terminal it prints how to get them and does not load anything', async () => {
    const r = rig({ ready: false });
    expect((await runVoice({}, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
    expect(r.lines.join('\n')).toMatch(/npm ci --prefix/);
    expect(r.load).not.toHaveBeenCalled();
    r.cleanup();
  });
  it('a failure to load the native pieces closes the agent and fails with the reason', async () => {
    const r = rig({ platform: 'darwin', arch: 'arm64' });
    r.load.mockImplementationOnce(() => { throw new Error('dlopen failed'); });
    expect((await runVoice({}, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
    expect(r.lines.join('\n')).toMatch(/Could not start voice: dlopen failed.*Input Monitoring/);
    r.cleanup();
  });

  it('one shared server: the agent is given the bridge url, token and the run id the server started under', async () => {
    const r = rig();
    await runVoice({}, ctx(r.dataDir), r.deps);
    const runId = r.startServer.mock.calls[0][1];
    expect(runId).toMatch(/^voice-\d+$/);
    expect(r.newAgent.mock.calls[0][3]).toEqual({ url: 'http://127.0.0.1:1/mcp', token: 't', runId });
    expect(r.startServer).toHaveBeenCalledTimes(1);
    r.cleanup();
  });

  it('clawdcursor is started with its PowerShell bridge kept for a day, and with the run id', () => {
    const e = realtimeEntry(ctx('/d'), 'voice-5');
    expect(e.env).toEqual({ CLAWDCURSOR_RUN_ID: 'voice-5', CLAWD_BRIDGE_IDLE_MS: '86400000' });
    expect(e.args).toEqual(['/c/cli.js', 'mcp', '--compact']);
  });
  it('warms the model with half a second of silence once it is loaded, without delaying Ready', async () => {
    const calls: number[] = [];
    const r = rig({ hold: true, model: Promise.resolve({ transcribe: async (s: Float32Array) => { calls.push(s.length); return ''; } }) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => {
      expect(calls).toEqual([8000]);
      expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true);
    }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });
  it('a recording made during the warm-up waits for it, then is transcribed', async () => {
    let release!: () => void;
    let n = 0;
    const model = { transcribe: async () => { if (n++ === 0) await new Promise<void>(res => { release = res; }); return 'draw a clock'; } };
    const r = rig({ hold: true, model: Promise.resolve(model) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    r.keys.onKey('down'); r.keys.onChunk!(new Float32Array(16000).fill(0.1)); await new Promise(res => setTimeout(res, TAP_MS + 20)); r.keys.onKey('up');
    await new Promise(res => setTimeout(res, 400));
    expect(r.sent).toEqual([]);                  // the warm-up is still running
    expect(r.lines).not.toContain('Still loading the speech model ...');   // the model is loaded: not that message
    release();
    await vi.waitFor(() => {
      expect(r.sent).toEqual(['draw a clock']);
    }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });

  describe('stop ends realtime', () => {
    it('a stop while running ends it: one goodbye line, hook, agent and server closed, exit 0', async () => {
      const r = rig({ hold: true });
      let stop = () => {};
      r.deps.watchStop = (_d, on) => { stop = () => on('cli'); return () => {}; };
      const done = runVoice({}, ctx(r.dataDir), r.deps);
      await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
      stop();
      const res = await done;
      expect(res.exitCode).toBe(0);
      expect(r.lines.filter(l => l === 'Stopped (clawdcursor stop). Goodbye.')).toHaveLength(1);
      expect(r.events).toEqual(expect.arrayContaining(['hook stop', 'agent closed', 'bridge closed']));
      expect(r.closed.bridge).toBe(1);
      r.cleanup();
    });
    it("the pill's Stop keeps realtime and leaves the stop in place (no resume); `clawdcursor stop` still ends it", async () => {
      const r = rig({ hold: true });
      let on: (by: string) => void = () => {};
      const resume = vi.fn(async () => true);
      r.deps.resume = resume;
      r.deps.watchStop = (_d, cb) => { on = cb; return () => {}; };
      const done = runVoice({}, ctx(r.dataDir), r.deps);
      await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
      on('pill');
      await vi.waitFor(() => expect(r.lines.some(l => /^Stopped \(the pill\)\. (Say 'hey realtime' or tap|Tap) Ctrl\+Win\.$/.test(l))).toBe(true));
      expect(resume).not.toHaveBeenCalled();           // other agents stay stopped too
      expect(r.lines.some(l => l.endsWith('Goodbye.'))).toBe(false);
      expect(r.closed.bridge).toBe(0);
      expect(r.events).not.toContain('hook stop');
      on('cli');                                       // `clawdcursor stop` ends it
      const res = await done;
      expect(res.exitCode).toBe(0);
      expect(r.lines.filter(l => l === 'Stopped (clawdcursor stop). Goodbye.')).toHaveLength(1);
      expect(r.closed.bridge).toBe(1);
      r.cleanup();
    });
    it('the clawdcursor server dying for good ends realtime with a message and a non-zero exit', async () => {
      const r = rig({ hold: true });
      const done = runVoice({}, ctx(r.dataDir), r.deps);
      await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
      r.die(new Error('clawdcursor stopped twice within a minute and cannot be kept running. Start realtime again.'));
      const res = await done;
      expect(res.exitCode).toBe(1);
      expect(r.lines.some(l => /stopped twice within a minute/.test(l))).toBe(true);
      expect(r.closed.bridge).toBe(1);
      r.cleanup();
    });
    it('a second realtime says so and exits 1, without touching the microphone, the hook or the server', async () => {
      const r = rig();
      r.deps.claimLock = () => ({ ok: false, pid: 4242 });
      const res = await runVoice({}, ctx(r.dataDir), r.deps);
      expect(res.exitCode).toBe(1);
      expect(r.lines).toContain('Realtime is already running (pid 4242).');
      expect(r.events).toEqual([]);
      r.cleanup();
    });
    it('the lock is let go when realtime ends', async () => {
      const r = rig();
      let released = 0;
      r.deps.claimLock = () => ({ ok: true, release: () => { released++; } });
      const done = runVoice({}, ctx(r.dataDir), r.deps);
      await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
      r.quit();
      await done;
      expect(released).toBe(1);
      r.cleanup();
    });
    it('starting again clears a stop from before, and says so in one line', async () => {
      const r = rig();
      const resume = vi.fn(async () => true);
      r.deps.stopped = () => true; r.deps.resume = resume;
      await runVoice({}, ctx(r.dataDir), r.deps);
      expect(resume).toHaveBeenCalledTimes(1);
      expect(r.lines.filter(l => /Control was stopped earlier/.test(l))).toHaveLength(1);
      r.cleanup();
    });
    it('no stop in force: nothing is cleared and nothing is said', async () => {
      const r = rig();
      const resume = vi.fn(async () => true);
      r.deps.resume = resume;
      await runVoice({}, ctx(r.dataDir), r.deps);
      expect(resume).not.toHaveBeenCalled();
      expect(r.lines.join('\n')).not.toMatch(/stopped earlier/);
      r.cleanup();
    });
  });
  describe('hotkey choice', () => {
    const save = (r: ReturnType<typeof rig>, c: unknown) => fs.writeFileSync(path.join(r.dataDir, 'realtime.json'), JSON.stringify(c));
    it('uses the saved hotkey, and --hotkey overrides it for one run', async () => {
      const a = rig(); save(a, { hotkey: 'Ctrl+Alt+F9' });
      await runVoice({}, ctx(a.dataDir), a.deps);
      expect(a.lines.find(l => l.startsWith('Ready'))).toMatch(/tap Ctrl\+Alt\+F9 to talk/);
      const b = rig(); save(b, { hotkey: 'Ctrl+Alt+F9' });
      await runVoice({ hotkey: 'Ctrl+Shift+F9' }, ctx(b.dataDir), b.deps);
      expect(b.lines.find(l => l.startsWith('Ready'))).toMatch(/tap Ctrl\+Shift\+F9/);
      a.cleanup(); b.cleanup();
    });
    it('a clashing hotkey is refused with the reason, before anything loads', async () => {
      const r = rig();
      expect((await runVoice({ hotkey: 'Ctrl+Alt+Space' }, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
      expect(r.lines.join('\n')).toMatch(/Claude desktop app.*clawdcursor hotkey/);
      expect(r.load).not.toHaveBeenCalled();
      r.cleanup();
    });
  });
  describe('agent and model choice', () => {
    const save = (r: ReturnType<typeof rig>, c: unknown) => fs.writeFileSync(path.join(r.dataDir, 'realtime.json'), JSON.stringify(c));
    const ready = (r: ReturnType<typeof rig>) => r.lines.find(l => l.startsWith('Ready'))!;

    it('with nothing saved: the default model, and the Ready line names only the agent', async () => {
      const r = rig();
      await runVoice({}, ctx(r.dataDir), r.deps);
      expect(r.newAgent.mock.calls[0][4]).toBeUndefined();
      expect(ready(r)).toMatch(/^Ready \(claude\): tap/);
      r.cleanup();
    });
    it('the saved model is used and named in the Ready line', async () => {
      const r = rig();
      save(r, { agent: 'claude', model: 'sonnet' });
      await runVoice({}, ctx(r.dataDir), r.deps);
      expect(r.newAgent.mock.calls[0][4]).toBe('sonnet');
      expect(ready(r)).toMatch(/^Ready \(claude, Sonnet 5\.5\): tap/);
      r.cleanup();
    });
    it('the saved agent is used when --agent is not given', async () => {
      const r = rig({ codex: true });
      save(r, { agent: 'codex' });
      await runVoice({}, ctx(r.dataDir), r.deps);
      expect(r.newAgent.mock.calls[0][0]).toBe('codex');
      expect(ready(r)).toMatch(/^Ready \(codex, one run per request\)/);
      r.cleanup();
    });
    it('--model overrides the saved model for one run', async () => {
      const r = rig();
      save(r, { agent: 'claude', model: 'sonnet' });
      await runVoice({ model: 'opus' }, ctx(r.dataDir), r.deps);
      expect(r.newAgent.mock.calls[0][4]).toBe('opus');
      expect(ready(r)).toMatch(/Ready \(claude, Opus 5\.5\)/);
      r.cleanup();
    });
    it('--agent overrides the saved agent, and the saved model (which belongs to the other agent) is not used', async () => {
      const r = rig({ codex: true });
      save(r, { agent: 'claude', model: 'sonnet' });
      await runVoice({ agent: 'codex' }, ctx(r.dataDir), r.deps);
      expect(r.newAgent.mock.calls[0][0]).toBe('codex');
      expect(r.newAgent.mock.calls[0][4]).toBeUndefined();
      expect(ready(r)).not.toMatch(/Sonnet/);
      r.cleanup();
    });
    it('--model with --agent codex passes the name as given', async () => {
      const r = rig({ codex: true });
      await runVoice({ agent: 'codex', model: 'gpt-x' }, ctx(r.dataDir), r.deps);
      expect(r.newAgent.mock.calls[0][4]).toBe('gpt-x');
      expect(ready(r)).toMatch(/Ready \(codex, gpt-x, one run per request\)/);
      r.cleanup();
    });
  });
});

describe('the realtime entry', () => {
  it('puts the channel token in the clawdcursor server\'s environment, and not in the agent\'s', async () => {
    const { realtimeEntry } = await import('../src/voice/run');
    const e = realtimeEntry({ node: 'node', coreEntry: '/c/cli.js', coreVersion: '1', dataDir: '/d' }, 'run1', 'tok'.repeat(12));
    expect(e.env.CLAWDCURSOR_RT_TOKEN).toBe('tok'.repeat(12));
    expect(e.env.CLAWDCURSOR_RUN_ID).toBe('run1');
    expect(realtimeEntry({ node: 'node', coreEntry: '/c/cli.js', coreVersion: '1', dataDir: '/d' }, 'run1').env.CLAWDCURSOR_RT_TOKEN).toBeUndefined();
  });
});

describe('the wake word is only for a computer that can afford it', () => {
  it('a decode over the limit: the wake word is off, said once, and doctor can read why', async () => {
    const r = rig({ hold: true });
    r.deps.wakeProbe = async () => ({ ok: false, ms: 1500, at: '2026-12-16T00:00:00.000Z' });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines).toContain('Wake word off: this PC is too slow for it; tap Ctrl+Win.'));
    expect(readWakeStatus(r.dataDir)).toEqual({ ok: false, ms: 1500, at: '2026-12-16T00:00:00.000Z' });
    r.quit(); await done;
    r.cleanup();
  });
  it('a fast one: nothing is said, and the status says on', async () => {
    const r = rig({ hold: true });
    r.deps.wakeProbe = async () => ({ ok: true, ms: 120, at: 'x' });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(readWakeStatus(r.dataDir)?.ok).toBe(true));
    expect(r.lines.some(l => /Wake word off/.test(l))).toBe(false);
    r.quit(); await done;
    r.cleanup();
  });
});

describe('CLAWD_WAKE_TRACE', () => {
  it('off: no writer, and no file or folder is created', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-trace-'));
    expect(wakeTraceWriter(dir, {})).toBeUndefined();
    expect(wakeTraceWriter(dir, { CLAWD_WAKE_TRACE: '0' })).toBeUndefined();
    expect(fs.readdirSync(dir)).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('on: lines are appended to logs/realtime-wake.log in the data dir', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-trace-'));
    const w = wakeTraceWriter(dir, { CLAWD_WAKE_TRACE: '1' })!;
    w('2026-12-16T00:00:00.000Z kws-hit'); w('2026-12-16T00:00:01.000Z rejected text="hello"');
    expect(fs.readFileSync(path.join(dir, 'logs', 'realtime-wake.log'), 'utf8')).toBe('2026-12-16T00:00:00.000Z kws-hit\n2026-12-16T00:00:01.000Z rejected text="hello"\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('stop while the agent is starting', () => {
  const tick = () => new Promise(res => setTimeout(res, 30));
  it('a stop cancels the calls still in the shared server, and each agent process is given the server\'s own address for it', async () => {
    const r = rig({ hold: true });
    const stopCalls = vi.fn();
    const lease = vi.fn(() => ({ url: 'http://127.0.0.1:1/mcp/abc', end() {} }));
    Object.assign(r.bridge, { stopCalls, lease });
    let typed: (l: string) => void = () => {};
    r.deps.typedInput = cb => { typed = cb; return () => {}; };
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.newAgent).toHaveBeenCalledTimes(1));
    const server = r.newAgent.mock.calls[0][3] as unknown as { lease: () => { url: string } };
    expect(server.lease().url).toBe('http://127.0.0.1:1/mcp/abc');
    typed('stop');
    await tick();
    expect(stopCalls).toHaveBeenCalledTimes(1);
    r.quit(); await done; r.cleanup();
  });
  it('a "stop" typed while the agent is still starting cancels the request: it is never sent, and the warm-up is left alone', async () => {
    let up!: () => void;
    const r = rig({ hold: true, warm: () => new Promise(res => { up = () => res({ ok: true }); }) });
    let typed: (l: string) => void = () => {};
    r.deps.typedInput = cb => { typed = cb; return () => {}; };
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
    typed('draw a clock');
    await tick();
    typed('stop');
    await tick();
    expect(r.lines).toContain('Stopped (typed "stop").');
    up();
    await tick();
    expect(r.sent).toEqual([]);
    expect(r.events).not.toContain('agent abort');
    typed('draw a clock');
    await vi.waitFor(() => expect(r.sent).toEqual([expect.stringMatching(/the person stopped it after \d+ s; it had called: nothing.*\n\ndraw a clock$/)]));
    r.quit(); await done; r.cleanup();
  });
  it('the same after a model switch: the request waiting for the fresh agent is cancelled', async () => {
    let warms = 0; let up!: () => void;
    const r = rig({ hold: true, codex: true, warm: () => (++warms === 1 ? Promise.resolve({ ok: true }) : new Promise(res => { up = () => res({ ok: true }); })) });
    const link = { pill() {}, level() {}, lines() {}, answer() {}, menu() {} } as unknown as Link;
    (r.bridge as unknown as { link: Link }).link = link;
    let typed: (l: string) => void = () => {};
    r.deps.typedInput = cb => { typed = cb; return () => {}; };
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
    await vi.waitFor(() => expect(r.newAgent).toHaveBeenCalledTimes(1));
    link.onChoose!('model:codex:default');
    typed('draw a clock');
    await vi.waitFor(() => expect(r.newAgent).toHaveBeenCalledTimes(2));
    typed('stop');
    await tick();
    up();
    await tick();
    expect(r.sent).toEqual([]);
    r.quit(); await done; r.cleanup();
  });
});

describe('typed exit and quit', () => {
  it('end realtime like the menu\'s Quit (exit 0, server closed) and never reach the agent', async () => {
    for (const word of ['exit', ' Quit ']) {
      const r = rig({ hold: true });
      let typed: (l: string) => void = () => {};
      r.deps.typedInput = cb => { typed = cb; return () => {}; };
      const done = runVoice({}, ctx(r.dataDir), r.deps);
      await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true));
      typed(word);
      expect((await done).exitCode).toBe(0);
      expect(r.closed.bridge).toBe(1);
      expect(r.sent).toEqual([]);
      r.cleanup();
    }
  });
});

describe('the pill menu, as run.ts wires it', () => {
  const menuLink = () => {
    const l = { menus: [] as { items: { id?: string; hint?: string; disabled?: boolean; children?: { id?: string; hint?: string; disabled?: boolean }[] }[] }[], pill() {}, level() {}, lines() {}, answer() {}, menu(m: never) { this.menus.push(m); } } as unknown as Link & { menus: { items: { id?: string; hint?: string; disabled?: boolean; children?: { id?: string; hint?: string; disabled?: boolean }[] }[] }[] };
    return l;
  };
  const speakOnce = async (r: ReturnType<typeof rig>) => {
    r.keys.onKey('down'); r.keys.onChunk!(new Float32Array(16000).fill(0.1)); await new Promise(res => setTimeout(res, TAP_MS + 20)); r.keys.onKey('up');
    await new Promise(res => setTimeout(res, 400));
  };
  it('a model chosen on the menu is saved, and the next request runs on it in a fresh conversation', async () => {
    const r = rig({ hold: true, codex: true, model: Promise.resolve({ transcribe: async () => 'draw a clock' }) });
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => {
      expect(r.newAgent).toHaveBeenCalledTimes(1);
    }, { timeout: 2000, interval: 5 });
    link.onChoose!('model:codex:default');
    expect(readRealtimeConfig(r.dataDir)).toEqual({ agent: 'codex' });
    expect(r.lines).toContain('Model: Codex default.');
    // The fresh agent is started at the choice, not at the next request: that request does not pay for the start.
    await vi.waitFor(() => expect(r.newAgent).toHaveBeenCalledTimes(2), { timeout: 2000, interval: 5 });
    expect(r.sent).toEqual([]);
    await speakOnce(r);
    expect(r.newAgent).toHaveBeenCalledTimes(2);
    expect(r.newAgent.mock.calls[1][0]).toBe('codex');
    expect(r.newAgent.mock.calls[1][4]).toBeUndefined();
    expect(r.events).toContain('agent closed');           // the first conversation is let go
    expect(r.sent).toEqual(['draw a clock']);
    link.onChoose!('model:claude:opus');
    expect(readRealtimeConfig(r.dataDir)).toEqual({ agent: 'claude', model: 'opus' });
    r.quit(); await done; r.cleanup();
  });
  it('a model chosen while a request runs leaves that request alone: the fresh agent starts when it ends', async () => {
    const r = rig({ hold: true, codex: true });
    let finish!: () => void;
    const first: VoiceAgent = { followUps: true, send: () => new Promise(res => { finish = () => res({ ok: true, text: 'ok' }); }), abort() {}, close: () => r.events.push('first closed') };
    const base = r.newAgent.getMockImplementation()!;
    r.newAgent.mockImplementationOnce(((which: string) => { base(which); return first; }) as never);
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    let typed: (l: string) => void = () => {};
    r.deps.typedInput = cb => { typed = cb; return () => {}; };
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.newAgent).toHaveBeenCalledTimes(1), { timeout: 2000, interval: 5 });
    typed('draw a clock');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { timeout: 2000, interval: 5 });
    link.onChoose!('model:codex:default');
    await new Promise(res => setTimeout(res, 50));
    expect(r.newAgent).toHaveBeenCalledTimes(1);
    expect(r.events).not.toContain('first closed');
    finish();
    await vi.waitFor(() => { expect(r.newAgent).toHaveBeenCalledTimes(2); expect(r.events).toContain('first closed'); }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });
  it('an agent that is not installed shows disabled and cannot be chosen', async () => {
    const r = rig({ hold: true });   // codex is not installed in this rig
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => {
      const model = link.menus.at(-1)!.items.find(i => i.id === 'model')!;
      expect(model.children!.find(c => c.id === 'model:codex:default')).toMatchObject({ disabled: true, hint: 'not installed' });
    }, { timeout: 2000, interval: 5 });
    link.onChoose!('model:codex:default');
    expect(readRealtimeConfig(r.dataDir)).toEqual({});
    r.quit(); await done; r.cleanup();
  });
  it('the wake word, the microphone and the hotkey choices are saved next to the rest of realtime.json', async () => {
    const r = rig({ hold: true });
    r.deps.wakeProbe = async () => ({ ok: true, ms: 100, at: '' });
    fs.writeFileSync(path.join(r.dataDir, 'realtime.json'), JSON.stringify({ agent: 'claude', model: 'sonnet' }));
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    link.onChoose!('wake:toggle');
    expect(readRealtimeConfig(r.dataDir)).toEqual({ agent: 'claude', model: 'sonnet', wake: false });
    link.onChoose!('wake:toggle');
    expect(readRealtimeConfig(r.dataDir)).toEqual({ agent: 'claude', model: 'sonnet' });
    r.quit(); await done; r.cleanup();
  });
  it('a saved "wake word off": no dormant start, and Ready does not mention it', async () => {
    const r = rig({});
    r.deps.wakeProbe = async () => ({ ok: true, ms: 100, at: '' });
    fs.writeFileSync(path.join(r.dataDir, 'realtime.json'), JSON.stringify({ wake: false }));
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    await runVoice({}, ctx(r.dataDir), r.deps);
    expect(r.lines.find(l => l.startsWith('Ready'))).not.toMatch(/hey realtime/);
    r.cleanup();
  });
  it('Quit on the menu ends realtime as Ctrl+C does: exit 0, the server closed', async () => {
    const r = rig({ hold: true });
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    link.onChoose!('quit');
    expect((await done).exitCode).toBe(0);
    expect(r.closed.bridge).toBe(1);
    r.cleanup();
  });
});

describe('the speech model, as run.ts wires it', () => {
  const menuLink = () => ({ menus: [] as unknown[], pill() {}, level() {}, lines() {}, answer() {}, menu(m: unknown) { this.menus.push(m); } }) as unknown as Link;
  const plant110 = (dataDir: string) => {
    const dir = path.join(dataDir, 'voice', 'models', 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8');
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) fs.writeFileSync(path.join(dir, n), 'x');
  };
  const speakOnce = async (r: ReturnType<typeof rig>) => {
    r.keys.onKey('down'); r.keys.onChunk!(new Float32Array(16000).fill(0.1)); await new Promise(res => setTimeout(res, TAP_MS + 20)); r.keys.onKey('up');
    await new Promise(res => setTimeout(res, 400));
  };
  const withLoader = (r: ReturnType<typeof rig>, made: { paths: string[]; heard: string }) => {
    const orig = r.deps.load!;
    r.deps.load = ((...a: Parameters<typeof orig>) => ({ ...orig(...a), loadRecognizer: async (p: { encoder: string }) => { made.paths.push(p.encoder); return { transcribe: async (s: Float32Array) => (s.length === 8000 ? '' : made.heard) }; } })) as never;
  };

  it('starts on the saved model when it is in place, else on the most accurate one that is', async () => {
    const a = rig({});
    plant110(a.dataDir);
    fs.writeFileSync(path.join(a.dataDir, 'realtime.json'), JSON.stringify({ speech: 'parakeet-110m' }));
    await runVoice({}, ctx(a.dataDir), a.deps);
    expect(a.load.mock.calls[0][2]).toMatchObject({ encoder: expect.stringContaining('110m') });
    a.cleanup();
    const b = rig({});
    fs.writeFileSync(path.join(b.dataDir, 'realtime.json'), JSON.stringify({ speech: 'parakeet-110m' }));   // saved, but not in place
    await runVoice({}, ctx(b.dataDir), b.deps);
    expect(b.load.mock.calls[0][2]).toMatchObject({ encoder: expect.stringContaining('0.6b') });
    b.cleanup();
  });
  it('only the 110M in place (no 0.6B): realtime starts on it without asking for a download', async () => {
    const r = rig({ ready: false });
    for (const [p, v] of Object.entries(VOICE_PACKAGES)) {
      const dir = path.join(depsDir(r.dataDir), 'node_modules', p);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: p, version: v }));
    }
    plant110(r.dataDir);
    expect((await runVoice({}, ctx(r.dataDir), r.deps)).exitCode).toBe(0);
    expect(r.load.mock.calls[0][2]).toMatchObject({ encoder: expect.stringContaining('110m') });
    r.cleanup();
  });
  it('choosing an installed model on the menu loads it, uses it for the next request and saves it', async () => {
    const r = rig({ hold: true, model: Promise.resolve({ transcribe: async () => 'old model heard this' }) });
    plant110(r.dataDir);
    const made = { paths: [] as string[], heard: 'new model heard this' };
    withLoader(r, made);
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(r.lines.some(l => l.startsWith('Ready'))).toBe(true), { timeout: 2000, interval: 5 });
    await speakOnce(r);
    expect(r.sent).toEqual(['old model heard this']);
    link.onChoose!('speech:parakeet-110m');
    await vi.waitFor(() => {
      expect(made.paths).toHaveLength(1);
      expect(made.paths[0]).toContain('110m');
      expect(readRealtimeConfig(r.dataDir)).toEqual({ speech: 'parakeet-110m' });
      expect(r.lines).toContain('Speech model: Parakeet 110M.');
    }, { timeout: 2000, interval: 5 });
    await speakOnce(r);
    expect(r.sent).toEqual(['old model heard this', 'new model heard this']);
    r.quit(); await done; r.cleanup();
  });
  it('a confirmed download runs in the background, then the model is used; nothing is downloaded without that choice', async () => {
    const r = rig({ hold: true });
    const got: string[] = [];
    r.deps.downloadSpeech = async (dataDir, asset, onProgress) => { got.push(asset.name); onProgress(50, 100); plant110(dataDir); onProgress(100, 100); };
    const made = { paths: [] as string[], heard: 'x' };
    withLoader(r, made);
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await new Promise(res => setTimeout(res, 30));
    expect(got).toEqual([]);
    link.onChoose!('speech:parakeet-110m');   // not in place: no download from this
    expect(got).toEqual([]);
    link.onChoose!('speech-get:parakeet-110m');
    await vi.waitFor(() => {
      expect(got).toEqual(['sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2']);
      expect(made.paths).toHaveLength(1);
      expect(readRealtimeConfig(r.dataDir)).toEqual({ speech: 'parakeet-110m' });
    }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });
  it('the wake check is run again for the new model (and its result written for doctor)', async () => {
    const r = rig({ hold: true });
    const probed: unknown[] = [];
    r.deps.wakeProbe = async rec => { probed.push(rec); return { ok: true, ms: 100, at: 'x' }; };
    plant110(r.dataDir);
    const made = { paths: [] as string[], heard: 'x' };
    withLoader(r, made);
    const link = menuLink(); (r.bridge as unknown as { link: Link }).link = link;
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => {
      expect(probed).toHaveLength(1);
    }, { timeout: 2000, interval: 5 });
    link.onChoose!('speech:parakeet-110m');
    await vi.waitFor(() => {
      expect(probed).toHaveLength(2);
    }, { timeout: 2000, interval: 5 });
    r.quit(); await done; r.cleanup();
  });
});

describe('the faster English model, when the default is too slow', () => {
  const NAME = 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2';
  const plant110 = (dataDir: string) => {
    const dir = path.join(dataDir, 'voice', 'models', 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8');
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) fs.writeFileSync(path.join(dir, n), 'x');
  };
  /** The default model probes slow; the 110M probes as `fast` says. Nothing is fetched but through the stub. */
  const setup = (o: { locale?: string; fast?: boolean; saved?: Record<string, unknown>; downloadFails?: boolean; have110?: boolean } = {}) => {
    const r = rig({ hold: true });
    r.deps.locale = () => o.locale ?? 'en-US';
    r.deps.autoRetryMs = 5;
    const probed: unknown[] = [];
    const slow = { transcribe: async () => '' };
    r.deps.wakeProbe = async rec => { probed.push(rec); return rec === slow ? { ok: false, ms: 1500, at: 'x' } : { ok: o.fast !== false, ms: o.fast === false ? 1200 : 150, at: 'y' }; };
    const orig = r.deps.load!;
    const made: string[] = [];
    r.deps.load = ((...a: Parameters<typeof orig>) => ({ ...orig(...a), recognizer: Promise.resolve(slow), loadRecognizer: async (p: { encoder: string }) => { made.push(p.encoder); return { transcribe: async () => 'fast model' }; } })) as never;
    const got: string[] = [];
    r.deps.downloadSpeech = async (dataDir, asset, onProgress) => {
      got.push(asset.name);
      if (o.downloadFails) throw new Error('HTTP 503 from github.com.');
      onProgress(50, 100); plant110(dataDir); onProgress(100, 100);
    };
    if (o.have110) plant110(r.dataDir);
    if (o.saved) fs.writeFileSync(path.join(r.dataDir, 'realtime.json'), JSON.stringify(o.saved));
    return { r, got, made, probed };
  };
  /** Runs, waits until `until` holds (no `until`: a short fixed window, for the tests that show nothing else happens), then quits. */
  const run = async (t: ReturnType<typeof setup>, until?: () => void) => {
    const done = runVoice({}, ctx(t.r.dataDir), t.r.deps);
    if (until) await vi.waitFor(until, { timeout: 2000, interval: 5 });
    else await new Promise(res => setTimeout(res, 80));
    t.r.quit(); await done;
  };

  it('English and too slow: the 110M is fetched without asking, tried, used when it passes, and says so once', async () => {
    const t = setup();
    await run(t, () => {
      expect(t.probed).toHaveLength(3);
      expect(readWakeStatus(t.r.dataDir)).toMatchObject({ ok: true, ms: 150 });
      expect(readRealtimeConfig(t.r.dataDir)).toEqual({ speechAuto: 'parakeet-110m' });
      expect(t.r.lines.filter(l => /slow with the accurate speech model/.test(l))).toHaveLength(1);
    });
    expect(t.got).toEqual([NAME]);
    expect(t.made).toHaveLength(1);
    expect(t.probed).toHaveLength(3);
    expect(readWakeStatus(t.r.dataDir)).toMatchObject({ ok: true, ms: 150 });
    expect(readRealtimeConfig(t.r.dataDir)).toEqual({ speechAuto: 'parakeet-110m' });
    expect(t.r.lines.filter(l => /slow with the accurate speech model/.test(l))).toHaveLength(1);
    expect(t.r.lines.some(l => /^Wake word off/.test(l))).toBe(false);
  });
  it('a PC that was only busy at the first probe: the default is probed again first, and nothing is downloaded, switched or saved', async () => {
    const r = rig({ hold: true });
    r.deps.locale = () => 'en-US'; r.deps.autoRetryMs = 5;
    let n = 0;
    r.deps.wakeProbe = async () => (n++ === 0 ? { ok: false, ms: 1500, at: 'x' } : { ok: true, ms: 200, at: 'y' });
    r.deps.downloadSpeech = async () => { throw new Error('must not download'); };
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => expect(n).toBeGreaterThanOrEqual(2), { timeout: 2000, interval: 5 });
    await new Promise(res => setTimeout(res, 30));   // a third probe would show by now
    expect(n).toBe(2);
    r.quit(); await done;
    expect(r.lines.some(l => /slow with the accurate/.test(l) || /^Wake word off/.test(l))).toBe(false);
    expect(readRealtimeConfig(r.dataDir)).toEqual({});
    expect(readWakeStatus(r.dataDir)).toMatchObject({ ok: true });
  });
  it('the next start uses the one it picked, and the default is probed first no more', async () => {
    const t = setup({ saved: { speechAuto: 'parakeet-110m' }, have110: true });
    await run(t, () => expect(t.r.load.mock.calls.length).toBeGreaterThan(0));
    expect(t.r.load.mock.calls[0][2]).toMatchObject({ encoder: expect.stringContaining('110m') });
    expect(t.got).toEqual([]);
  });
  it('not English: the default is kept, nothing is fetched, the wake word is off as before', async () => {
    const t = setup({ locale: 'de-DE' });
    await run(t, () => expect(t.r.lines).toContain('Wake word off: this PC is too slow for it; tap Ctrl+Win.'));
    expect(t.got).toEqual([]);
    expect(t.r.lines).toContain('Wake word off: this PC is too slow for it; tap Ctrl+Win.');
  });
  it('a model the person chose is never replaced', async () => {
    const t = setup({ saved: { speech: 'parakeet-0.6b' } });
    await run(t, () => expect(t.r.lines).toContain('Wake word off: this PC is too slow for it; tap Ctrl+Win.'));
    expect(t.got).toEqual([]);
    expect(readRealtimeConfig(t.r.dataDir)).toEqual({ speech: 'parakeet-0.6b' });
    expect(t.r.lines).toContain('Wake word off: this PC is too slow for it; tap Ctrl+Win.');
  });
  it('already downloaded: nothing is fetched, it is only tried', async () => {
    const t = setup({ have110: true });
    await run(t, () => expect(readRealtimeConfig(t.r.dataDir)).toEqual({ speechAuto: 'parakeet-110m' }));
    expect(t.got).toEqual([]);
    expect(readRealtimeConfig(t.r.dataDir)).toEqual({ speechAuto: 'parakeet-110m' });
  });
  it('the 110M is no quicker: the default is kept, said so, and nothing is saved', async () => {
    const t = setup({ fast: false });
    await run(t, () => {
      expect(t.r.lines).toContain('The faster model is no quicker on this PC: keeping the accurate one.');
      expect(t.r.lines).toContain('Wake word off: this PC is too slow for it; tap Ctrl+Win.');
    });
    expect(t.r.lines).toContain('The faster model is no quicker on this PC: keeping the accurate one.');
    expect(t.r.lines).toContain('Wake word off: this PC is too slow for it; tap Ctrl+Win.');
    expect(readRealtimeConfig(t.r.dataDir)).toEqual({});
  });
  it('a download that fails is said plainly and the default is kept', async () => {
    const t = setup({ downloadFails: true });
    await run(t, () => expect(t.r.lines).toContain('Could not get the faster speech model: HTTP 503 from github.com.'));
    expect(t.r.lines).toContain('Could not get the faster speech model: HTTP 503 from github.com.');
    expect(t.made).toEqual([]);
    expect(readRealtimeConfig(t.r.dataDir)).toEqual({});
  });
  it('a fast PC: the default is used and nothing else happens', async () => {
    const r = rig({ hold: true });
    r.deps.locale = () => 'en-US';
    r.deps.wakeProbe = async () => ({ ok: true, ms: 100, at: 'x' });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await new Promise(res => setTimeout(res, 50));
    r.quit(); await done;
    expect(readRealtimeConfig(r.dataDir)).toEqual({});
  });
  it('the setup line says once that Ctrl+C cancels, unless the command already did', async () => {
    const a = rig({ ready: false });
    a.deps.setup!.npm = async () => 1;
    await runVoice({ yes: true }, ctx(a.dataDir), a.deps);
    expect(a.lines.filter(l => /Ctrl\+C cancels/.test(l))).toHaveLength(1);
    const b = rig({ ready: false });
    b.deps.setup!.npm = async () => 1;
    await runVoice({ yes: true, announced: true }, ctx(b.dataDir), b.deps);
    expect(b.lines.filter(l => /Ctrl\+C cancels/.test(l))).toHaveLength(0);
  });
});

describe('what Claude Code runs on is said once at the start', () => {
  const run = async (status: Partial<CliStatus>) => {
    const r = rig();
    r.deps.detect = { claude: async () => ({ ...cli('claude'), ...status }), codex: async () => cli('codex', false) };
    await runVoice({}, ctx(r.dataDir), r.deps);
    r.cleanup();
    return r;
  };
  it('a key in the environment behind a sign-in: the line says the key is not passed on, and the agent is started with that status', async () => {
    const r = await run({ detail: 'claude.ai, max subscription', dropEnv: ['ANTHROPIC_API_KEY'] });
    expect(r.lines.filter(l => l.startsWith('Claude Code runs on'))).toEqual(['Claude Code runs on your sign-in (claude.ai, max subscription): ANTHROPIC_API_KEY in the environment is not passed to it.']);
    expect(r.newAgent.mock.calls[0][1]).toMatchObject({ dropEnv: ['ANTHROPIC_API_KEY'] });
  });
});

describe('an agent on an API key: asked before realtime starts, never billed unnoticed', () => {
  const onKey: Partial<CliStatus> = { detail: 'api_key', keyEnv: ['ANTHROPIC_API_KEY'] };
  const run = async (o: { isTTY?: boolean; answer?: string; env?: NodeJS.ProcessEnv; codex?: Partial<CliStatus>; claude?: Partial<CliStatus>; agent?: string; model?: string; saved?: RealtimeConfig; after?: Partial<CliStatus> } = {}) => {
    const r = rig({ isTTY: o.isTTY });
    const asked: string[] = [];
    if (o.saved) writeRealtimeConfig(r.dataDir, o.saved);
    r.deps.detect = { claude: async () => ({ ...cli('claude'), ...(o.claude ?? onKey) }), codex: async () => (o.codex ? { ...cli('codex'), ...o.codex } : cli('codex', false)) };
    r.deps.askLine = async q => { asked.push(q); return o.answer ?? ''; };
    r.deps.signIn = async c => ({ ...cli(c.id), ...o.after });
    r.deps.env = o.env ?? {};
    const res = await runVoice({ agent: o.agent, model: o.model }, ctx(r.dataDir), r.deps);
    const config = readRealtimeConfig(r.dataDir);
    r.cleanup();
    return { ...r, res, asked, config };
  };
  const chatgpt = { detail: 'Logged in using ChatGPT' };
  it('no terminal: it does not start (no server, no agent, no Ready), and says how to sign in or opt in', async () => {
    const r = await run({ isTTY: false });
    expect(r.res.exitCode).toBe(1);
    expect(r.asked).toEqual([]);
    expect(r.lines).toEqual(['Claude Code is not signed in to a plan. It would run on ANTHROPIC_API_KEY from the environment. Nothing was run, so nothing was billed. To use your plan, run `claude auth login`. To run on the key, set CLAWDCURSOR_ALLOW_API_KEY=1.']);
    expect(r.startServer).not.toHaveBeenCalled();
    expect(r.newAgent).not.toHaveBeenCalled();
  });
  it('a terminal, and the person stops: nothing starts and nothing is saved', async () => {
    const r = await run({ isTTY: true, answer: '4', codex: chatgpt, saved: { agent: 'claude', model: 'opus' } });
    expect(r.res.exitCode).toBe(1);
    expect(r.asked).toHaveLength(1);
    expect(r.lines.at(-1)).toMatch(/^Stopped\. Nothing was run, so nothing was billed\./);
    expect(r.config).toEqual({ agent: 'claude', model: 'opus' });
    expect(r.startServer).not.toHaveBeenCalled();
    expect(r.newAgent).not.toHaveBeenCalled();
  });
  it('a terminal, and the person signs in: realtime starts on the plan, on the saved model, with the key left out', async () => {
    const r = await run({ isTTY: true, answer: '', codex: chatgpt, saved: { agent: 'claude', model: 'opus' }, after: { detail: 'claude.ai, max subscription', dropEnv: ['ANTHROPIC_API_KEY'] } });
    expect(r.res.exitCode).toBe(0);
    expect(r.lines).toContain('Signed in to Claude Code.');
    expect(r.newAgent.mock.calls[0][0]).toBe('claude');
    expect(r.newAgent.mock.calls[0][1]).toMatchObject({ dropEnv: ['ANTHROPIC_API_KEY'] });
    expect(r.newAgent.mock.calls[0][4]).toBe('opus');
    expect(r.config).toEqual({ agent: 'claude', model: 'opus' });
  });
  it('a terminal, and the person takes the signed-in Codex: it starts on Codex\'s own model, and that is kept with every other setting', async () => {
    const r = await run({ isTTY: true, answer: '2', codex: chatgpt, saved: { agent: 'claude', model: 'opus', mic: 'USB Mic', wake: false } });
    expect(r.res.exitCode).toBe(0);
    expect(r.newAgent.mock.calls[0][0]).toBe('codex');
    expect(r.newAgent.mock.calls[0][4]).toBeUndefined();
    expect(r.lines).toContain('Realtime uses Codex from now on.');
    expect(r.config).toEqual({ agent: 'codex', mic: 'USB Mic', wake: false });
  });
  it('the other agent taken in a run with --agent is for that run: the saved choice stays', async () => {
    const r = await run({ isTTY: true, answer: '2', agent: 'claude', model: 'opus', codex: chatgpt, saved: { agent: 'claude', model: 'opus' } });
    expect(r.newAgent.mock.calls[0][0]).toBe('codex');
    expect(r.newAgent.mock.calls[0][4]).toBeUndefined();   // --model opus was for Claude Code
    expect(r.config).toEqual({ agent: 'claude', model: 'opus' });
  });
  it('signed out with no key: a terminal asks (sign in now), no terminal ends with the way to sign in', async () => {
    const claude = { signedIn: false, fix: 'Claude Code is not signed in: run `claude` once and sign in.' };
    const t = await run({ isTTY: true, answer: '1', claude, saved: { agent: 'claude' }, after: { detail: 'claude.ai' } });
    expect(t.res.exitCode).toBe(0);
    expect(t.lines).toContain('Claude Code is not signed in.');
    const n = await run({ isTTY: false, claude, saved: { agent: 'claude' } });
    expect(n.res.exitCode).toBe(1);
    expect(n.asked).toEqual([]);
    expect(n.lines).toEqual([claude.fix]);
  });
  it('nothing installed, or the agent asked for is not: no question, as before', async () => {
    const r = await run({ isTTY: true, claude: { exe: null, signedIn: null, fix: 'install it' }, saved: { agent: 'claude' } });
    expect(r.res.exitCode).toBe(1);
    expect(r.asked).toEqual([]);
    expect(r.lines).toEqual(['install it']);
  });
  it('a terminal, and the person chooses the key: realtime starts on it', async () => {
    const r = await run({ isTTY: true, answer: 'key' });
    expect(r.res.exitCode).toBe(0);
    expect(r.lines).toContain("  Or type \"key\" to use the key: requests are billed to that key's account.");
    expect(r.lines.some(l => l.startsWith('Using the key'))).toBe(true);
    expect(r.newAgent.mock.calls[0][1]).toMatchObject({ keyEnv: ['ANTHROPIC_API_KEY'] });
  });
  it('the start says once how to change the agent or model; Linux has no pill menu to name', async () => {
    const r = rig(); await runVoice({}, ctx(r.dataDir), r.deps); r.cleanup();
    expect(r.lines.filter(l => l.startsWith('Change the agent or model'))).toEqual(['Change the agent or model: right-click the pill, or run `clawdcursor doctor`.']);
    const x = rig({ platform: 'linux' }); await runVoice({}, ctx(x.dataDir), x.deps); x.cleanup();
    expect(x.lines).toContain('Change the agent or model: run `clawdcursor doctor`.');
  });
  it('CLAWDCURSOR_ALLOW_API_KEY=1: starts with one line and no question, with no terminal too', async () => {
    const r = await run({ isTTY: false, env: { CLAWDCURSOR_ALLOW_API_KEY: '1' } });
    expect(r.res.exitCode).toBe(0);
    expect(r.asked).toEqual([]);
    expect(r.lines).toContain("Claude Code runs on ANTHROPIC_API_KEY from the environment (CLAWDCURSOR_ALLOW_API_KEY is set): requests are billed to that key's account.");
    expect(r.newAgent).toHaveBeenCalledTimes(1);
  });
  it('Codex signed in with an API key is asked about the same way', async () => {
    const r = await run({ isTTY: false, agent: 'codex', claude: {}, codex: { detail: 'Logged in using an API key', keyLogin: true } });
    expect(r.res.exitCode).toBe(1);
    expect(r.lines[0]).toMatch(/^Codex is not signed in to a plan\. It would run on the API key it is signed in with\. Nothing was run/);
    expect(r.lines[0]).toMatch(/Or use Claude Code, which is signed in: `clawdcursor realtime --agent claude`\.$/);
    expect(r.newAgent).not.toHaveBeenCalled();
  });
  it('the pill menu does not switch to an agent that is on a key: it offers the sign-in, and once signed in that agent is used', async () => {
    const r = rig({ hold: true });
    r.deps.detect = { claude: async () => ({ ...cli('claude'), ...onKey }), codex: async () => ({ ...cli('codex'), detail: 'Logged in using ChatGPT' }) };
    r.deps.env = {};
    const link = { menus: [] as { items: { id?: string; children?: { id?: string; hint?: string; disabled?: boolean }[] }[] }[], pill() {}, level() {}, lines() {}, answer() {}, menu(m: never) { this.menus.push(m); } } as unknown as Link & { menus: { items: { id?: string; children?: { id?: string; hint?: string; disabled?: boolean }[] }[] }[] };
    (r.bridge as unknown as { link: Link }).link = link;
    const signIn = vi.fn(async (_c: CliStatus, _s?: AbortSignal) => ({ ...cli('claude') }));
    r.deps.signIn = signIn;
    const done = runVoice({ agent: 'codex' }, ctx(r.dataDir), r.deps);
    await vi.waitFor(() => {
      const model = link.menus.at(-1)!.items.find(i => i.id === 'model')!;
      expect(model.children!.map(c => c.id)).toContain('signin:claude');
    }, { timeout: 2000, interval: 5 });
    link.onChoose!('model:claude:default');
    await new Promise(res => setTimeout(res, 50));
    expect(readRealtimeConfig(r.dataDir)).toEqual({});
    expect(r.newAgent).toHaveBeenCalledTimes(1);
    expect(r.newAgent.mock.calls[0][0]).toBe('codex');
    link.onChoose!('signin:claude');
    await vi.waitFor(() => expect(r.newAgent).toHaveBeenCalledTimes(2), { timeout: 2000, interval: 5 });
    expect(r.newAgent.mock.calls[1][0]).toBe('claude');
    expect(signIn.mock.calls[0][0]).toMatchObject({ id: 'claude' });
    expect(signIn.mock.calls[0][1]).toBeInstanceOf(AbortSignal);   // without the terminal, which realtime is using
    expect(readRealtimeConfig(r.dataDir)).toEqual({ agent: 'claude' });
    r.quit(); await done; r.cleanup();
  });
});
