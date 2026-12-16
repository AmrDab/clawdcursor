import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { CliStatus } from '../src/detect';
import type { VoiceAgent } from '../src/voice/agent';
import { runVoice, type VoiceDeps } from '../src/voice/run';
import { VOICE_PACKAGES, depsDir, type SetupDeps } from '../src/voice/setup';
import { modelPaths } from '../src/voice/models';

const ctx = (dataDir: string) => ({ coreVersion: '2.5.0', coreEntry: '/c/cli.js', node: 'node', dataDir });
const cli = (id: 'claude' | 'codex', ok = true): CliStatus => ok
  ? { id, exe: `/bin/${id}`, version: '1', signedIn: true, detail: null, fix: null }
  : { id, exe: null, version: null, signedIn: null, detail: null, fix: `${id} missing` };

function rig(o: { platform?: string; arch?: string; claude?: boolean; codex?: boolean; ready?: boolean; isTTY?: boolean; warm?: () => Promise<{ ok: boolean; note?: string }> } = {}) {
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
  const agent: VoiceAgent = { followUps: true, ...(o.warm ? { warm: () => { events.push('agent warm'); return o.warm!(); } } : {}), send: async () => ({ ok: true, text: 'ok' }), abort() {}, close: () => events.push('agent closed') };
  let quit: () => void = () => {};
  const load = vi.fn((_d: string, hotkey: string) => {
    events.push(`load ${hotkey}`);
    return { hook: { start: () => events.push('hook start'), stop: () => events.push('hook stop') }, newMic: () => ({ start() {}, stop() {} }), recognizer: { transcribe: async () => '' } };
  });
  const closed = { bridge: 0 };
  const bridge = { url: 'http://127.0.0.1:1/mcp', token: 't', caller: { call: async () => ({ ok: true, text: '' }) }, certainty: { reset() {}, describe: () => '' }, close: async () => { closed.bridge++; events.push('bridge closed'); } };
  const startServer = vi.fn(async (_c: unknown, _runId: string) => { events.push('server'); return bridge; });
  const newAgent = vi.fn((which: string) => { events.push(`agent ${which}`); return agent; });
  const deps: Partial<VoiceDeps> = {
    setup,
    detect: { claude: async () => cli('claude', o.claude ?? true), codex: async () => cli('codex', o.codex ?? false) },
    load: load as never, newAgent: newAgent as never, startServer: startServer as never,
    untilQuit: shutdown => new Promise(resolve => { quit = () => { shutdown(); resolve(); }; setImmediate(() => quit()); }),
  };
  return { dataDir, lines, events, deps, load, newAgent, startServer, bridge, closed, cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

describe('clawdcursor realtime', () => {
  it('prints one ready line with the hotkey, runs until quit, and releases hook and agent', async () => {
    const r = rig();
    const res = await runVoice({}, ctx(r.dataDir), r.deps);
    expect(res.exitCode).toBe(0);
    const ready = r.lines.filter(l => l.startsWith('Ready'));
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatch(/hold Ctrl\+Win to talk, release to send/);
    expect(ready[0]).toMatch(/Ctrl\+C to quit/);
    expect(r.events).toEqual(['server', 'load ctrl+meta', 'agent claude', 'hook start', 'hook stop', 'agent closed', 'bridge closed']);
    r.cleanup();
  });
  it('starts the server before the model loads and the agent after it, and prints Ready only once the agent is up and the hotkey is live', async () => {
    let up!: (r: { ok: boolean }) => void;
    const r = rig({ warm: () => new Promise(res => { up = res; }) });
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await new Promise(res => setTimeout(res, 20));
    expect(r.events).toEqual(['server', 'load ctrl+meta', 'agent claude', 'agent warm']);   // the server first, the model next, the agent once the server is up
    expect(r.lines.some(l => l.startsWith('Ready'))).toBe(false);
    expect(r.events).not.toContain('hook start');
    up({ ok: true });
    await done;
    expect(r.events.indexOf('hook start')).toBeGreaterThan(r.events.indexOf('agent warm'));
    expect(r.lines.filter(l => l.startsWith('Ready'))).toHaveLength(1);
    r.cleanup();
  });
  it('an agent that cannot start fails voice without a Ready line, and is closed', async () => {
    const r = rig({ warm: async () => ({ ok: false, note: 'the clawdcursor MCP server did not connect (failed)' }) });
    expect((await runVoice({}, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
    expect(r.lines.join('\n')).toMatch(/Could not start claude: the clawdcursor MCP server did not connect/);
    expect(r.lines.some(l => l.startsWith('Ready'))).toBe(false);
    expect(r.events).toContain('agent closed');
    r.cleanup();
  });
  it('--hotkey is used; the macOS default is Ctrl+Option+Space', async () => {
    const a = rig();
    await runVoice({ hotkey: 'Ctrl+Shift+F9' }, ctx(a.dataDir), a.deps);
    expect(a.lines.find(l => l.startsWith('Ready'))).toMatch(/hold Ctrl\+Shift\+F9/);
    const b = rig({ platform: 'darwin', arch: 'arm64' });
    await runVoice({}, ctx(b.dataDir), b.deps);
    expect(b.lines.find(l => l.startsWith('Ready'))).toMatch(/hold Ctrl\+Cmd/);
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
    expect(r.newAgent).toHaveBeenCalledWith('codex', expect.anything(), expect.anything(), expect.anything());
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
  it('the server is stopped when the agent cannot start', async () => {
    const r = rig({ warm: async () => ({ ok: false, note: 'claude exited' }) });
    expect((await runVoice({}, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
    expect(r.closed.bridge).toBe(1);
    r.cleanup();
  });
  it('the model load does not wait for the server: it is waited for only before the agent', async () => {
    const r = rig();
    let up!: () => void;
    r.deps.startServer = (async () => { r.events.push('server'); await new Promise<void>(res => { up = res; }); return r.bridge; }) as never;
    const done = runVoice({}, ctx(r.dataDir), r.deps);
    await new Promise(res => setTimeout(res, 20));
    expect(r.events).toEqual(['server', 'load ctrl+meta']);   // loaded while the server is still starting; no agent yet
    up();
    await done;
    expect(r.events.slice(0, 3)).toEqual(['server', 'load ctrl+meta', 'agent claude']);
    r.cleanup();
  });
  it('a model that fails to load stops the server', async () => {
    const r = rig();
    r.deps.load = (() => { throw new Error('bad model'); }) as never;
    expect((await runVoice({}, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
    expect(r.closed.bridge).toBe(1);
    r.cleanup();
  });
  it('a server that cannot start is a clear failure and no agent is started', async () => {
    const r = rig();
    r.deps.startServer = async () => { throw new Error('spawn failed'); };
    expect((await runVoice({}, ctx(r.dataDir), r.deps)).exitCode).toBe(1);
    expect(r.lines.join('\n')).toMatch(/clawdcursor did not start: spawn failed/);
    expect(r.newAgent).not.toHaveBeenCalled();
    r.cleanup();
  });
});
