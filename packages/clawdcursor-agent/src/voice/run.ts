/**
 * `clawdcursor realtime`: hold a hotkey, speak, release. The speech is transcribed offline (Parakeet via sherpa-onnx) and the
 * text goes to the person's own Claude Code or Codex, which acts on the desktop through clawdcursor; clawdcursor's
 * on-screen pill shows the work. No spoken reply, no cloud speech API, no key. Exit: 0 on Ctrl+C, 1 when it cannot start.
 */
import * as path from 'path';
import * as readline from 'readline';
import { agentName, askLine, claudeAuthLine, codexModels, detectClaude, detectCodex, keyAllowed, keyUse, onPlan, settleAgent, signIn, type CliStatus, type ModelChoice } from '../detect';
import { mcpEntry } from '../runners';
import type { CoreContext } from '../task';
import { createAgent, pickAgent, type VoiceAgent } from './agent';
import { agentTrace } from './agent-trace';
import { randomBytes } from 'crypto';
import { connectUpstream, startBridge, type Bridge } from './bridge';
import { createHook, createMicFactory, createMicList, createRecognizer, depsRequire, type Hook, type Mic, type MicDevice, type Recognizer } from './engine';
import { defaultHotkey, describeHotkey, hotkeyClash, parseHotkey } from './hotkey';
import { modelLabel, readRealtimeConfig, writeRealtimeConfig } from './config';
import type { AgentAvail } from './menu';
import { deferredLink } from './link';
import { claimLock, realEnv, type Claim } from './lock';
import { DEFAULT_MODEL_ID, FASTER_MODEL_ID, SPEECH_MODELS, installAsset, installedSpeech, isEnglishLocale, mb, speechModel, speechPaths, type ModelAsset, type ModelPaths } from './models';
import { probeWake, writeWakeStatus, type WakeStatus } from './wake';
import fs from 'fs';
import { createHandoff, sweepStaleHandoffs } from './handoff';
import { VoiceSession, type MenuDeps } from './session';
import { isStoppedNow, resumeControl, watchStop } from './stop-watch';
import { defaultSetupDeps, ensureVoiceModels, ensureVoicePackages, missingPackages, unsupportedReason, type SetupDeps } from './setup';
import { missingModels } from './models';
import { addLesson, ensureLessonsFile, lessonCount, recordRun, relevantLessons, reviewPrompt } from './learn';
import { watchTestFeed } from './test-feed';
import { sendReport } from './report';
import { openInDefaultApp, startReview, type Review } from './review';

/** Half a second of silence at the model's 16 kHz. */
const WARMUP_SAMPLES = 8000;

export interface VoiceOptions { agent?: string; hotkey?: string; saveAudio?: string; yes?: boolean;
  /** One run's model (--model); the saved choice (doctor) otherwise. */
  model?: string;
  /** false (--no-instant): every request goes to the agent. */
  instant?: boolean;
  /** The command already said "(Ctrl+C cancels)" for the add-on it installed: not said again for the speech packages and model. */
  announced?: boolean }

/** The parts `runVoice` reaches outside for, replaceable in tests. */
export interface VoiceDeps {
  setup: SetupDeps;
  detect: { claude(): Promise<CliStatus>; codex(): Promise<CliStatus> };
  /** Load the native pieces (after setup). */
  load(dataDir: string, hotkey: string, modelsFor: ModelPaths, ctx?: CoreContext): { hook: Hook; newMic(device?: number): Mic; mics?(): MicDevice[]; recognizer: Promise<Recognizer>; /** Another speech model, loaded (the menu's Speech model). */ loadRecognizer?(paths: ModelPaths): Promise<Recognizer> };
  /** How long to wait before probing the default model a second time, before it is given up for the faster one (default 15 s). */
  autoRetryMs?: number;
  /** The system language (Intl locale), for the faster English model. */
  locale?(): string;
  /** Download a speech model into place (hash-checked, models.ts installAsset). */
  downloadSpeech?(dataDir: string, asset: ModelAsset, onProgress: (done: number, total: number) => void): Promise<void>;
  /** The one clawdcursor server both the instant commands and the agent use (bridge.ts); `runId` is its CLAWDCURSOR_RUN_ID. */
  startServer(ctx: CoreContext, runId: string): Promise<Bridge>;
  /** Times a decode to decide whether the wake word is affordable (wake.ts); false: no wake word. */
  wakeProbe?: ((r: Recognizer) => Promise<WakeStatus>) | false;
  /** Test hook: the single-instance lock (lock.ts). */
  claimLock?(ctx: CoreContext): Claim;
  newAgent(which: 'claude' | 'codex', cli: CliStatus & { exe: string }, ctx: CoreContext, server: { url: string; token: string; runId: string; lease?: Bridge['lease'] }, model?: string): VoiceAgent;
  /** Resolves when the person quits (Ctrl+C). */
  untilQuit(shutdown: () => void): Promise<void>;
  /** A stop (pill, `clawdcursor stop`) is the person ending realtime: call `onStop` once. Returns the function that stops watching. */
  watchStop(dataDir: string, onStop: (by: string) => void): () => void;
  /** Is a stop from before still in force? And clear it (`clawdcursor resume`). */
  stopped(dataDir: string): boolean;
  resume(ctx: CoreContext): Promise<boolean>;
  /** Test hooks: the review call after a troubled run (review.ts) and opening lessons.md. */
  review?(which: 'claude' | 'codex', o: { exe: string; model?: string; prompt: string; dropEnv?: string[] }): Review;
  openFile?(file: string): void;
  watchFeed?(file: string, onLine: (line: string) => void): () => void;
  /** Lines typed in realtime's terminal (readTyped). */
  typedInput?(onLine: (line: string) => void): (() => void) | null;
  /** The models Codex offers (detect.ts), for the pill's menu. */
  codexModels(c: CliStatus): Promise<ModelChoice[]>;
  /** Test hooks: the answer to the question when the agent is not ready (detect.ts settleAgent), the sign-in it starts, and the environment it reads. */
  askLine?(question: string): Promise<string>;
  signIn?(c: CliStatus, signal?: AbortSignal): Promise<CliStatus>;
  env?: NodeJS.ProcessEnv;
}

/**
 * A request typed in realtime's terminal, sent with Enter. Read in the terminal's own line mode, so the terminal echoes and
 * edits the line and Ctrl+C stays a signal. Only a terminal counts: piped input is not a person typing (the test feed is for that).
 */
export function readTyped(onLine: (line: string) => void, input: NodeJS.ReadStream = process.stdin): (() => void) | null {
  if (!input.isTTY) return null;
  const rl = readline.createInterface({ input, terminal: false });
  rl.on('line', onLine);
  return () => rl.close();
}

/** How realtime starts its clawdcursor: core's PowerShell bridge stops after 10 idle minutes and the next call pays a cold start of seconds, so it is kept for a day. */
export function realtimeEntry(ctx: CoreContext, runId: string, rtToken?: string) {
  const e = mcpEntry({ node: ctx.node, coreEntry: ctx.coreEntry, runId });
  // The token is in this server's environment alone: not the agent's (it gets the bridge's own token), not its prompt, not its MCP config.
  return { ...e, env: { ...e.env, CLAWD_BRIDGE_IDLE_MS: '86400000', ...(rtToken ? { CLAWDCURSOR_RT_TOKEN: rtToken } : {}) } };
}

const REAL: Omit<VoiceDeps, 'setup'> = {
  detect: { claude: detectClaude, codex: detectCodex },
  codexModels,
  load(dataDir, hotkey, models, ctx) {
    const req = depsRequire(dataDir);
    return { hook: createHook(req, hotkey, process.platform, { watcher: ctx?.macKeyWatcher }), newMic: createMicFactory(req), mics: createMicList(req), recognizer: createRecognizer(req, models), loadRecognizer: p => createRecognizer(req, p) };
  },
  downloadSpeech: (dataDir, asset, onProgress) => installAsset(dataDir, asset, { onProgress }),
  startServer: async (ctx, runId) => {
    const rtToken = randomBytes(32).toString('hex');
    return startBridge(await connectUpstream(realtimeEntry(ctx, runId, rtToken)), { rtToken });
  },
  newAgent: (which, cli, ctx, server, model) => createAgent(which, { cli, node: ctx.node, coreEntry: ctx.coreEntry, server, model, trace: agentTrace(ctx.dataDir, process.env, which), notes: (request, skip) => relevantLessons(ctx.dataDir, request, skip) }),
  untilQuit(shutdown) {
    return new Promise(resolve => {
      // Ctrl+C, a kill, and the terminal window being closed (SIGHUP; SIGBREAK on Windows): all end it cleanly.
      const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
      const quit = () => { for (const sg of signals) process.removeListener(sg, quit); shutdown(); resolve(); };
      for (const sg of signals) process.on(sg, quit);
    });
  },
  watchStop,
  stopped: isStoppedNow,
  resume: ctx => resumeControl(ctx.node, ctx.coreEntry),
};

/**
 * CLAWD_WAKE_TRACE=1: one line per wake-word event (the time, the spotter's hit, the transcriber's text, confirmed or not) appended to
 * <dataDir>/logs/realtime-wake.log, to tune the wake word on a real voice. Text only, no audio. Off: nothing is written, nothing created.
 */
export function wakeTraceWriter(dataDir: string, env: NodeJS.ProcessEnv): ((line: string) => void) | undefined {
  if (env.CLAWD_WAKE_TRACE !== '1') return undefined;
  const file = path.join(dataDir, 'logs', 'realtime-wake.log');
  return line => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${line}\n`); } catch { /* a trace must never matter */ } };
}

/** One realtime at a time (lock.ts); the lock is let go however this ends. */
export async function runVoice(opts: VoiceOptions, ctx: CoreContext, deps: Partial<VoiceDeps> = {}): Promise<{ exitCode: number }> {
  const setup0 = deps.setup ?? defaultSetupDeps(ctx.dataDir);
  const claim = (deps.claimLock ?? ((c: CoreContext) => claimLock(c.dataDir, realEnv(c))))(ctx);
  if (!claim.ok) {
    setup0.out(`Realtime is already running${claim.pid ? ` (pid ${claim.pid})` : ''}.`);
    return { exitCode: 1 };
  }
  try { return await runVoiceLocked(opts, ctx, { ...deps, setup: setup0 }); } finally { claim.release(); }
}

async function runVoiceLocked(opts: VoiceOptions, ctx: CoreContext, deps: Partial<VoiceDeps>): Promise<{ exitCode: number }> {
  const setup = deps.setup ?? defaultSetupDeps(ctx.dataDir);
  const d = { ...REAL, ...deps, setup };
  const out = setup.out;
  const fail = (line: string) => { out(line); return { exitCode: 1 }; };

  const saved = readRealtimeConfig(ctx.dataDir);
  let hotkey: ReturnType<typeof parseHotkey>;
  try { hotkey = parseHotkey(opts.hotkey ?? saved.hotkey ?? defaultHotkey(setup.platform)); } catch (e) { return fail((e as Error).message); }
  const clash = hotkeyClash(hotkey, setup.platform);
  if (clash) return fail(`${clash} Choose another with \`clawdcursor hotkey\`.`);
  const unsupported = unsupportedReason(setup.platform, setup.arch);
  if (unsupported) return fail(unsupported);

  const [claude, codex] = await Promise.all([d.detect.claude(), d.detect.codex()]);
  const want = opts.agent ?? saved.agent;
  const found = pickAgent(want, claude, codex);
  // Installed but signed out is not the end in a terminal: the person can sign in from here.
  const signedOut = 'error' in found && setup.isTTY ? [claude, codex].find(c => c.exe && c.signedIn === false && (want === undefined || want === c.id)) : undefined;
  if ('error' in found && !signedOut) return fail(found.error);
  // An agent on an API key, not a plan, is billed per request: asked before anything runs, never billed unnoticed.
  const first = 'error' in found ? signedOut! : found.cli;
  const otherCli = first.id === 'claude' ? codex : claude;
  const cli = await settleAgent(first, { isTTY: setup.isTTY, ask: d.askLine ?? askLine, out, env: d.env, signIn: d.signIn,
    ...(onPlan(otherCli) && otherCli.signedIn ? { other: otherCli, otherCommand: `clawdcursor realtime --agent ${otherCli.id}` } : {}) });
  if (!cli) return { exitCode: 1 };
  const picked = { agent: cli.id, cli: cli as CliStatus & { exe: string } };
  if (cli.id !== first.id && !opts.agent) {   // the other one was chosen: kept, so the question is not asked at every start
    saved.agent = cli.id; delete saved.model;
    try { writeRealtimeConfig(ctx.dataDir, saved); out(`Realtime uses ${agentName(cli)} from now on.`); } catch (e) { out(`Could not save the choice: ${(e as Error).message}`); }
  }
  /** The agents the person agreed to run on a key: the pill menu offers no other one that is on a key (there is no terminal question there). */
  const keyOk = new Set<string>(keyUse(picked.cli) ? [picked.agent] : []);
  const mayRun = (c: CliStatus) => !keyUse(c) || keyOk.has(c.id) || keyAllowed(d.env);
  // Said once: the sign-in it runs on, and a key in the environment that is not passed to it.
  const authLine = claudeAuthLine(picked.cli);
  if (authLine) out(authLine);
  // The saved model belongs to the saved agent: another agent given with --agent runs on its own default.
  // --model named a model of the agent asked for: it does not go along to the other one.
  const model = (cli.id === first.id ? opts.model : undefined) ?? (picked.agent === saved.agent ? saved.model : undefined);

  // Installing without asking (the command passes yes in a terminal): said once that it can be cancelled, then each step says what it fetches.
  if (opts.yes && !opts.announced && (missingPackages(ctx.dataDir).length || missingModels(ctx.dataDir).length)) out('Setting up realtime (Ctrl+C cancels).');
  const pk = await ensureVoicePackages(setup, opts.yes === true);
  if (pk !== 'ready') return { exitCode: pk };
  const md = await ensureVoiceModels(setup, opts.yes === true);
  if (md !== 'ready') return { exitCode: md };

  // The speech model in use: the person's choice from the menu if it is in place, else what realtime picked for this PC, else the most accurate one in place.
  const inPlace = installedSpeech(ctx.dataDir);
  const wantedId = [saved.speech, saved.speechAuto].find(id => id && inPlace.includes(id));
  let speechId = wantedId ?? inPlace[0];
  if (!speechId) return fail('No speech model is in place.');

  // Starting clawdcursor again is the person giving control back: a stop left from before is cleared, as `clawdcursor resume` does.
  if (d.stopped(ctx.dataDir)) {
    await d.resume(ctx);
    out('Control was stopped earlier; starting realtime gives it back (as `clawdcursor resume` does).');
  }

  // One clawdcursor server for both ways in, the speech model and the agent all load in the background, in parallel. Ready
  // is printed as soon as the hook and the microphone are live: what is said before the rest is up waits for what it needs.
  const runId = `voice-${Date.now()}`;
  const serverP = d.startServer(ctx, runId);
  let server: Bridge | null = null;
  serverP.then(b => { server = b; b.onDeath?.(e => fatalFn(e)); }, () => { /* reported by fatal() */ });
  let fatalFn: (e: Error) => void = () => {};
  // The server is closed once, whichever path ends first.
  let closing: Promise<void> | null = null;
  const closeServer = (): Promise<void> => (closing ??= serverP.then(b => b.close(), () => undefined));
  let native: ReturnType<VoiceDeps['load']>;
  try {
    native = d.load(ctx.dataDir, describeSpec(hotkey), speechPaths(ctx.dataDir, speechId)!, ctx);
  } catch (e) {
    await closeServer();
    return fail(`Could not start voice: ${(e as Error).message}${setup.platform === 'darwin' ? ' (macOS: allow the Microphone and Input Monitoring for your terminal; see docs/realtime.md.)' : ''}`);
  }

  let agent: VoiceAgent | null = null;
  /** The newest agent that is up (warmed): what a stop kills. One still starting has nothing to kill, and killing its warm-up process would end realtime. */
  let ready: VoiceAgent | null = null;
  let modelUp = false;
  let agentUp = false;
  const said = new Set<string>();
  const once = (key: string, line: string) => { if (!said.has(key)) { said.add(key); out(line); } };

  const modelP = native.recognizer.then(r => { modelUp = true; return r; }, (e: Error) => { throw new Error(`Could not load the speech model: ${e.message}`); });
  // One decode of half a second of silence, so the first real request runs at full speed (the first decode is slower). It does
  // not delay Ready; a real recording waits for it only if it is already running.
  const warmedUp = modelP.then(r => r.transcribe(new Float32Array(WARMUP_SAMPLES))).then(() => undefined, () => undefined);
  // The recognizer in use. The menu may swap it for another model: decodes already running finish on the old one, the next uses the new.
  let live: { rec: Promise<Recognizer>; warm: Promise<void> } = { rec: modelP, warm: warmedUp };
  // The agent and model in use. The menu may change them (switchAgent): the next request then starts a fresh conversation on the new
  // ones, never the one running.
  let wanted: { agent: 'claude' | 'codex'; cli: CliStatus & { exe: string }; model?: string } = { agent: picked.agent, cli: picked.cli, model };
  const startAgent = (w: typeof wanted): Promise<VoiceAgent> => serverP.then(async s => {
    const a = d.newAgent(w.agent, w.cli, ctx, { url: s.url, token: s.token, runId, ...(s.lease ? { lease: () => s.lease!() } : {}) }, w.model);
    agent = a;
    const r = await (a.warm?.() ?? Promise.resolve({ ok: true } as { ok: boolean; note?: string }));
    if (!r.ok) throw new Error(`Could not start ${w.agent}: ${r.note ?? 'it exited'}`);
    agentUp = true;
    ready = a;
    if (r.note) out(`(${r.note})`);
    return a;
  }, (e: Error) => { throw new Error(`clawdcursor did not start: ${e.message}`); });
  let current = { key: `${wanted.agent}:${wanted.model ?? ''}`, p: startAgent(wanted) };
  const agentP = current.p;

  let finish: (code: number) => void = () => {};
  const failed = new Promise<number>(r => { finish = r; });
  let stopping = false;
  let session: VoiceSession | null = null;
  const fatal = (e: Error) => {
    if (stopping) return;
    stopping = true;
    out(e.message);
    if (session?.busy()) out('What you said meanwhile was discarded.');
    session?.shutdown();
    void closeServer().then(() => finish(1));
  };
  let stopTyping: (() => void) | null = null;
  /** `why`: what ended it, printed so that an end nobody expected can be traced to its cause. */
  const stoppedByPerson = (why: string) => {
    if (stopping) return;
    stopping = true;
    out(`Stopped (${why}). Goodbye.`);
    session?.shutdown();
    void closeServer().then(() => finish(0));
  };
  fatalFn = fatal;
  modelP.catch(fatal);
  agentP.catch(fatal);

  // What the session sees: each waits for what it needs, says so once, and keeps its order (the session is one request at a time).
  const recognizer: Recognizer = {
    async transcribe(samples) {
      if (!modelUp) once('model', 'Still loading the speech model ...');
      const { rec, warm } = live;
      const r = await rec;
      await warm;
      return r.transcribe(samples);
    },
  };
  // Counts "stop"s. A request still waiting for the agent to start (or for a model switch's fresh one) has no process to kill:
  // it notices the count moved when the agent is up, and is not sent.
  let aborts = 0;
  let sending = false;
  /** The menu chose another agent or model: a fresh conversation on it is started (and warmed), and the old one closed. */
  const useWanted = (): void => {
    const key = `${wanted.agent}:${wanted.model ?? ''}`;
    if (key === current.key) return;
    const old = current.p;
    current = { key, p: startAgent(wanted) };
    current.p.catch(() => undefined);   // a failed start is the reply of the request that uses it
    void old.then(a => a.close(), () => undefined);
  };
  const lazyAgent: VoiceAgent = {
    get followUps() { return wanted.agent === 'claude'; },
    runId,
    async send(text) {
      const abortsAtStart = aborts;
      if (!agentUp) once('server', 'Still starting clawdcursor ...');
      useWanted();
      sending = true;
      try {
        const a = await current.p;
        if (aborts !== abortsAtStart) return { ok: false, text: 'stopped', stopped: true };
        return await a.send(text);
      } catch (e) { return { ok: false, text: (e as Error).message }; }
      finally { sending = false; useWanted(); }   // a choice made on the menu during the request
    },
    abort() { aborts++; (ready as VoiceAgent | null)?.abort(); },
    close() { agent?.close(); },
  };
  const instant = opts.instant === false ? undefined : {
    async call(tool: string, args: Record<string, unknown>) {
      if (!server) once('server', 'Still starting clawdcursor ...');
      return (await serverP).caller.call(tool, args);
    },
  };
  const media = instant && {
    async call(tool: string, args: Record<string, unknown>) {
      if (!server) once('server', 'Still starting clawdcursor ...');
      return (await serverP).direct.call(tool, args);
    },
  };
  const certainty = { reset: () => (server as Bridge | null)?.certainty.reset(), describe: () => (server as Bridge | null)?.certainty.describe() ?? '' };

  // The wake word runs on the speech model: wanted unless this computer decodes too slowly (wake.ts). Known once the model is up.
  const wakeProbeOf = (r: Recognizer): Promise<boolean> => (d.wakeProbe || probeWake)(r).then(st => { writeWakeStatus(ctx.dataDir, st); return st.ok; }, () => false);
  // The default model too slow for the wake word on this PC, an English one: the faster English model is fetched, tried, and used if it passes.
  // Never over a model the person chose, and never for another language (the 110M is English only).
  let autoBusy: string | null = null;
  let speechChanged: (() => void) | undefined;
  const autoFaster = async (): Promise<boolean> => {
    const fast = speechModel(FASTER_MODEL_ID)!;
    const swapped = (): void => speechChanged?.();
    try {
      if (!installedSpeech(ctx.dataDir).includes(fast.id)) {
        out(`This PC is slow with the accurate speech model, so it is getting the faster English one (${mb(fast.asset.size)}).`);
        let last = -1;
        autoBusy = 'Downloading speech model 0%'; swapped();
        await (d.downloadSpeech ?? ((dir: string, a: ModelAsset, p: (done: number, total: number) => void) => installAsset(dir, a, { onProgress: p })))(ctx.dataDir, fast.asset, (done, total) => {
          const pct = Math.min(100, Math.floor((done / total) * 100));
          if (pct !== last) { last = pct; autoBusy = `Downloading speech model ${pct}%`; swapped(); }
        });
      } else out('This PC is slow with the accurate speech model, so it is trying the faster English one.');
      autoBusy = 'Loading speech model'; swapped();
      const paths = speechPaths(ctx.dataDir, fast.id);
      if (!paths || !native.loadRecognizer) return false;
      const rec = await native.loadRecognizer(paths);
      await rec.transcribe(new Float32Array(WARMUP_SAMPLES));
      if (!(await wakeProbeOf(rec))) { out('The faster model is no quicker on this PC: keeping the accurate one.'); return false; }
      speechId = fast.id;
      live = { rec: Promise.resolve(rec), warm: Promise.resolve() };
      try { writeRealtimeConfig(ctx.dataDir, { ...readRealtimeConfig(ctx.dataDir), speechAuto: fast.id }); } catch { /* it is chosen again next start */ }
      out(`Speech model: ${fast.label} (faster); the wake word is on.`);
      return true;
    } catch (e) {
      out(`Could not get the faster speech model: ${(e as Error).message}`);
      return false;
    } finally { autoBusy = null; swapped(); }
  };
  const mayAuto = () => !saved.speech && speechId === DEFAULT_MODEL_ID && isEnglishLocale((d.locale ?? (() => Intl.DateTimeFormat().resolvedOptions().locale))());
  const wakeCheck = d.wakeProbe === false ? undefined : warmedUp.then(() => modelP).then(wakeProbeOf, () => false).then(async ok => {
    if (ok || !mayAuto()) return ok;
    // A busy moment (boot, an update) can fail the probe on a fast PC, and the faster model would then stay for good: probe once more first. Nothing changes meanwhile.
    await new Promise<void>(res => { const t = setTimeout(res, d.autoRetryMs ?? 15_000); t.unref?.(); });
    if (await modelP.then(wakeProbeOf, () => false)) return true;
    return autoFaster();
  });
  wakeCheck?.catch(() => undefined);
  // The pill's right-click menu: what it may change, and what it reads (menu.ts). The CLIs are asked again, in the background, now and then.
  let statuses = { claude, codex, [cli.id]: cli };
  const availOf = (c: CliStatus): AgentAvail => (!c.exe ? 'missing' : c.signedIn === false || !mayRun(c) ? 'signin' : 'ok');
  const wakeWanted = saved.wake !== false;
  /** Codex's models for the menu, asked once it can be used: at the start, or after the person signs in to it. */
  let codexAsked = false;
  const listCodex = (): void => {
    if (codexAsked || availOf(statuses.codex) !== 'ok') return;
    codexAsked = true;
    void d.codexModels(statuses.codex).then(list => { menu.codexModels!.list = list; menu.codexModels!.changed?.(); }, () => { codexAsked = false; });
  };
  const menu: MenuDeps = {
    agent: picked.agent, model, avail: { claude: availOf(statuses.claude), codex: availOf(statuses.codex) }, wake: wakeWanted, mic: saved.mic,
    codexModels: { list: [] },
    detect: async () => {
      const before = statuses;
      const [c, x] = await Promise.all([d.detect.claude(), d.detect.codex()]);
      if (statuses === before) statuses = { claude: c, codex: x };   // else a sign-in finished meanwhile, and knows better
      listCodex();
      return { claude: availOf(statuses.claude), codex: availOf(statuses.codex) };
    },
    async signIn(which, signal) {
      const now = await (d.signIn ?? signIn)(statuses[which], signal);
      statuses = { ...statuses, [which]: now };
      if (availOf(now) === 'ok' && which === wanted.agent) current = { ...current, key: '' };   // its conversation is on the old sign-in: useWanted starts a fresh one
      listCodex();
      return availOf(now);
    },
    switchAgent(which, m) {
      const cli = statuses[which];
      if (availOf(cli) !== 'ok') return false;
      wanted = { agent: which, cli: cli as CliStatus & { exe: string }, model: m };
      if (!sending) useWanted();   // started now, not at the next request; one that is running is left alone
      return true;
    },
    save(patch) { try { writeRealtimeConfig(ctx.dataDir, { ...readRealtimeConfig(ctx.dataDir), ...patch }); } catch (e) { out(`Could not save the setting: ${(e as Error).message}`); } },
    quit: () => stoppedByPerson('Quit realtime on the pill menu'),
    speech: {
      get current() { return speechId; },
      busy: () => autoBusy,
      set changed(fn: (() => void) | undefined) { speechChanged = fn; },
      models: SPEECH_MODELS.map(m => ({ id: m.id, label: m.label, hint: m.hint, size: m.asset.size })),
      installed: () => installedSpeech(ctx.dataDir),
      async switchTo(id) {
        const paths = speechPaths(ctx.dataDir, id);
        if (!paths || !native.loadRecognizer) throw new Error('it is not in place.');
        const rec = await native.loadRecognizer(paths);
        await rec.transcribe(new Float32Array(WARMUP_SAMPLES));   // the first decode is slower: not on the person's first request
        speechId = id;
        live = { rec: Promise.resolve(rec), warm: Promise.resolve() };   // the old one is dropped once its last decode is done
        return { wake: d.wakeProbe === false ? undefined : wakeProbeOf(rec) };
      },
      async download(id, onProgress) {
        const m = speechModel(id);
        if (!m) throw new Error('unknown model.');
        const get = d.downloadSpeech ?? ((dir: string, a: ModelAsset, p: (done: number, total: number) => void) => installAsset(dir, a, { onProgress: p }));
        await get(ctx.dataDir, m.asset, (done, total) => onProgress(Math.min(100, Math.floor((done / total) * 100))));
      },
    },
  };
  try {
    sweepStaleHandoffs(ctx.dataDir);
    const learn = {
      count: () => lessonCount(ctx.dataDir),
      open: () => (d.openFile ?? openInDefaultApp)(ensureLessonsFile(ctx.dataDir)),
      save: (r: Parameters<typeof recordRun>[1], lesson: string | null) => { recordRun(ctx.dataDir, r, lesson); if (lesson) addLesson(ctx.dataDir, r.request, lesson); },
      review: (r: Parameters<typeof reviewPrompt>[0]) => (d.review ?? startReview)(wanted.agent, { exe: wanted.cli.exe, model: wanted.model, prompt: reviewPrompt(r), dropEnv: wanted.cli.dropEnv }),
    };
    const addonVersion = (() => { try { return (JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version?: string }).version ?? 'unknown'; } catch { return 'unknown'; } })();
    const report = () => sendReport(ctx.dataDir, { clawdcursor: ctx.coreVersion, addon: addonVersion, agent: wanted.agent, model: wanted.model, speech: speechId, wake: readRealtimeConfig(ctx.dataDir).wake !== false });
    session = new VoiceSession({ quit: () => stoppedByPerson('typed exit or quit'), learn, report, hook: native.hook, newMic: native.newMic, mics: native.mics, menu, platform: setup.platform, recognizer, agent: lazyAgent, out, saveAudio: opts.saveAudio,
      instant, stopCalls: () => (server as Bridge | null)?.stopCalls?.(), media, certainty, handoff: createHandoff(ctx.dataDir, runId), link: deferredLink(serverP.then(b => b.link)), wakeCheck, startDormant: !!wakeCheck && wakeWanted, wakeTrace: wakeTraceWriter(ctx.dataDir, process.env), resume: () => d.resume(ctx), stopInForce: () => d.stopped(ctx.dataDir), hotkeyLabel: describeHotkey(hotkey, setup.platform) });
    session.start();
    const feed = process.env.CLAWD_REALTIME_TEST_FEED;
    if (feed) { const live = session; (d.watchFeed ?? watchTestFeed)(feed, line => live.feedLine(line)); }
    { const live = session; stopTyping = (d.typedInput ?? readTyped)(line => live.typed(line)); }   // null: no terminal to type in
  } catch (e) {
    stopping = true;
    await closeServer();
    return fail(`Could not start voice: ${(e as Error).message}${setup.platform === 'darwin' ? ' (macOS: allow the Microphone and Input Monitoring for your terminal; see docs/realtime.md.)' : ''}`);
  }

  const label = describeHotkey(hotkey, setup.platform);
  out(`Ready (${picked.agent}${model ? `, ${modelLabel(model)}` : ''}${lazyAgent.followUps ? '' : ', one run per request'}): tap ${label} to talk hands-free, or hold it to talk and release to send${wakeCheck && wakeWanted ? ", or say 'hey realtime'" : ''}${stopTyping ? ', or type here' : ''}. "stop" cancels. Ctrl+C to quit.`);
  out(`Change the agent or model: ${setup.platform === 'linux' ? '' : 'right-click the pill, or '}run \`clawdcursor doctor\`.`);
  listCodex();
  const sess = session;
  // The pill's Stop only stops the work (realtime stays, dormant, control stays stopped until the next request); any other stop ends realtime.
  const cancelWatch = d.watchStop(ctx.dataDir, by => {
    if (by !== 'pill' || stopping || !session) { stoppedByPerson(by === 'cli' ? 'clawdcursor stop' : by === 'http' ? 'a stop over HTTP' : by === 'pill' ? 'the pill' : 'a stop'); return; }
    session.pillStop();   // the stop stays in force until the next request (session.ts)
  });
  const code = await Promise.race([
    d.untilQuit(() => { stopping = true; sess.shutdown(); }).then(() => 0),
    failed,
  ]);
  cancelWatch();
  stopTyping?.();
  // The clawdcursor process is closed before this returns, so that it exits cleanly and the next start finds no unclean exit.
  await closeServer();
  return { exitCode: code };
}

/** The hotkey as a string `parseHotkey` reads back (the hook parses it again against its own key table). */
function describeSpec(h: ReturnType<typeof parseHotkey>): string { return [...h.mods, ...(h.key ? [h.key] : [])].join('+'); }
