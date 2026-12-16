/**
 * `clawdcursor realtime`: hold a hotkey, speak, release. The speech is transcribed offline (Parakeet via sherpa-onnx) and the
 * text goes to the person's own Claude Code or Codex, which acts on the desktop through clawdcursor; clawdcursor's
 * on-screen pill shows the work. No spoken reply, no cloud speech API, no key. Exit: 0 on Ctrl+C, 1 when it cannot start.
 */
import { detectClaude, detectCodex, type CliStatus } from '../detect';
import { mcpEntry } from '../runners';
import type { CoreContext } from '../task';
import { createAgent, pickAgent, type VoiceAgent } from './agent';
import { connectUpstream, startBridge, type Bridge } from './bridge';
import { createHook, createMicFactory, createRecognizer, depsRequire, type Hook, type Mic, type Recognizer } from './engine';
import { defaultHotkey, describeHotkey, parseHotkey } from './hotkey';
import { modelPaths } from './models';
import { createHandoff, sweepStaleHandoffs } from './handoff';
import { VoiceSession } from './session';
import { defaultSetupDeps, ensureVoiceModels, ensureVoicePackages, unsupportedReason, type SetupDeps } from './setup';

export interface VoiceOptions { agent?: string; hotkey?: string; saveAudio?: string; yes?: boolean;
  /** false (--no-instant): every request goes to the agent. */
  instant?: boolean }

/** The parts `runVoice` reaches outside for, replaceable in tests. */
export interface VoiceDeps {
  setup: SetupDeps;
  detect: { claude(): Promise<CliStatus>; codex(): Promise<CliStatus> };
  /** Load the native pieces (after setup). */
  load(dataDir: string, hotkey: string, modelsFor: ReturnType<typeof modelPaths>): { hook: Hook; newMic(): Mic; recognizer: Recognizer };
  /** The one clawdcursor server both the instant commands and the agent use (bridge.ts); `runId` is its CLAWDCURSOR_RUN_ID. */
  startServer(ctx: CoreContext, runId: string): Promise<Bridge>;
  newAgent(which: 'claude' | 'codex', cli: CliStatus & { exe: string }, ctx: CoreContext, server: { url: string; token: string; runId: string }): VoiceAgent;
  /** Resolves when the person quits (Ctrl+C). */
  untilQuit(shutdown: () => void): Promise<void>;
}

const REAL: Omit<VoiceDeps, 'setup'> = {
  detect: { claude: detectClaude, codex: detectCodex },
  load(dataDir, hotkey, models) {
    const req = depsRequire(dataDir);
    return { hook: createHook(req, hotkey), newMic: createMicFactory(req), recognizer: createRecognizer(req, models) };
  },
  startServer: async (ctx, runId) => startBridge(await connectUpstream(mcpEntry({ node: ctx.node, coreEntry: ctx.coreEntry, runId }))),
  newAgent: (which, cli, ctx, server) => createAgent(which, { cli, node: ctx.node, coreEntry: ctx.coreEntry, server }),
  untilQuit(shutdown) {
    return new Promise(resolve => {
      const quit = () => { process.removeListener('SIGINT', quit); process.removeListener('SIGTERM', quit); shutdown(); resolve(); };
      process.on('SIGINT', quit);
      process.on('SIGTERM', quit);
    });
  },
};

export async function runVoice(opts: VoiceOptions, ctx: CoreContext, deps: Partial<VoiceDeps> = {}): Promise<{ exitCode: number }> {
  const setup = deps.setup ?? defaultSetupDeps(ctx.dataDir);
  const d = { ...REAL, ...deps, setup };
  const out = setup.out;
  const fail = (line: string) => { out(line); return { exitCode: 1 }; };

  let hotkey: ReturnType<typeof parseHotkey>;
  try { hotkey = parseHotkey(opts.hotkey ?? defaultHotkey(setup.platform)); } catch (e) { return fail((e as Error).message); }
  const unsupported = unsupportedReason(setup.platform, setup.arch);
  if (unsupported) return fail(unsupported);

  const [claude, codex] = await Promise.all([d.detect.claude(), d.detect.codex()]);
  const picked = pickAgent(opts.agent, claude, codex);
  if ('error' in picked) return fail(picked.error);

  const pk = await ensureVoicePackages(setup, opts.yes === true);
  if (pk !== 'ready') return { exitCode: pk };
  const md = await ensureVoiceModels(setup, opts.yes === true);
  if (md !== 'ready') return { exitCode: md };

  let session: VoiceSession;
  let agent: VoiceAgent | null = null;
  let bridge: Bridge | null = null;
  let note: string | undefined;
  let warm: Promise<{ ok: boolean; note?: string }> = Promise.resolve({ ok: true });
  try {
    out('Starting clawdcursor, the agent and the speech model ...');
    // One clawdcursor server for both ways in. Its process starts now and boots while this one loads the model (which blocks
    // it for seconds); it is waited for only right before the agent, which needs its address, and the instant commands
    // (the session is made after that) use it.
    const runId = `voice-${Date.now()}`;
    const serverP = d.startServer(ctx, runId);
    serverP.then(b => { bridge = b; }, () => { /* reported below */ });
    let native: ReturnType<VoiceDeps['load']>;
    try { native = d.load(ctx.dataDir, describeSpec(hotkey), modelPaths(ctx.dataDir)); }
    catch (e) { await serverP.catch(() => undefined); throw e; }   // so that the catch below can stop it
    let server: Bridge;
    try { server = await serverP; } catch (e) { throw new Error(`clawdcursor did not start: ${(e as Error).message}`); }
    bridge = server;
    agent = d.newAgent(picked.agent, picked.cli, ctx, { url: server.url, token: server.token, runId });
    warm = agent.warm?.() ?? Promise.resolve({ ok: true });
    sweepStaleHandoffs(ctx.dataDir);
    session = new VoiceSession({ ...native, agent, out, saveAudio: opts.saveAudio,
      instant: opts.instant === false ? undefined : server.caller, certainty: server.certainty, handoff: createHandoff(ctx.dataDir, agent.runId) });
    const warmed = await warm;
    if (!warmed.ok) { session.shutdown(); await server.close(); return fail(`Could not start ${picked.agent}: ${warmed.note ?? 'it exited'}`); }
    session.start();   // the hotkey is live only now: Ready means the model and the agent are both up
    note = warmed.note;
  } catch (e) {
    agent?.close();
    await bridge?.close();
    return fail(`Could not start voice: ${(e as Error).message}${setup.platform === 'darwin' ? ' (macOS: allow the Microphone and Input Monitoring for your terminal; see docs/realtime.md.)' : ''}`);
  }

  const label = describeHotkey(hotkey, setup.platform);
  out(`Ready (${picked.agent}${agent.followUps ? '' : ', one run per request'}): hold ${label} to talk, release to send. Escape while held, or saying "stop", cancels. Ctrl+C to quit.${note ? ` (${note})` : ''}`);
  await d.untilQuit(() => { session.shutdown(); void bridge?.close(); });
  return { exitCode: 0 };
}

/** The hotkey as a string `parseHotkey` reads back (the hook parses it again against its own key table). */
function describeSpec(h: ReturnType<typeof parseHotkey>): string { return [...h.mods, ...(h.key ? [h.key] : [])].join('+'); }
