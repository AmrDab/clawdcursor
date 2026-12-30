/**
 * The agent behind the voice: the person's own Claude Code or Codex, with clawdcursor as its only tool (the same
 * isolation as `clawdcursor task`). Claude Code stays up as ONE process across requests (stream-json on stdin), so a
 * follow-up ("now the second one") lands in the same conversation. `codex exec` takes one prompt per process, so Codex
 * starts a run per request.
 */
import type { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SERVER_NAME, killTree, start, type CliCommand } from '../hosts';
import { claudeMcpConfig, claudeTaskCommand, codexTaskCommand, mcpEntry, streamJsonUser, type McpEntry, type McpHttp } from '../runners';
import { claudeEvents, codexEvents, type TraceEvent } from '../trace';
import { onPlan, type CliStatus } from '../detect';
import type { AgentTrace } from './agent-trace';
import { CallRecorder, notesBlock, type CallRec } from './learn';

export const VOICE_PROMPT = [
  'You are the voice assistant for clawdcursor, a desktop-automation MCP server.',
  `Its tools (mcp__${SERVER_NAME}__*) are the only tools you have: carry out the person's spoken request on this computer's desktop with them.`,
  'Act immediately on what was clearly asked: do not ask to confirm it or describe a plan first.',
  'The request was transcribed from speech, so allow for transcription mistakes (similar-sounding words, dropped words, misspelled names) and act on the most likely meaning.',
  'Be fast: choose the route by what the task is on, act without looking when the result is predictable, and put the steps whose outcome you know into one batch call instead of looking between them.',
  "A web task that does not need the person's sign-ins (a search, looking something up, reading or filling in a public page, an online test): the browser tool. navigate opens the page in clawdcursor's own browser, with no connect first; read it with page_context or read_text (raise maxLength for a long page); act with click by visible text or selector, type, select_option. No screenshots, except a screenshot_region of an image the task needs (a picture puzzle).",
  'A site the person is signed in to (their mail, bank, accounts): their own browser, by element names (accessibility find, invoke, smart_click); a screenshot only as a last resort, and never restart their browser.',
  'A desktop app: element names (accessibility invoke and set_value), smart_click by visible label, keyboard shortcuts, window open_app. Do not start with a screenshot.',
  'Drawing, or placing or moving things on a canvas or board (Paint, a whiteboard, sticky notes on a board): one screenshot at the start to find the canvas and its objects, then plan every stroke or move and send them in ONE batch (up to 40 steps; one drag_path draws a whole stroke through its path, an array of {"x":n,"y":n}), then one screenshot_region check. In that batch pick tools and colours by name (accessibility invoke or smart_click): only strokes and moves use coordinates.',
  'Otherwise, a screenshot only after a name-based action has failed.',
  '"The note", "this", "it", "here" and "the window" mean what is in the app in front: never open another app for them.',
  'Change what is already there in place (fill, recolour, move, resize, edit): never delete or redo work the person can see unless they asked.',
  'Each tool result ends with a certainty line. Check once, before saying Done, never after each step: if any step since your last look (page_context, read_text, read_tree, copy_all_text or a screenshot) is under 80%, read the result by name (page_context or read_text on a web page, find or read_tree in an app), or on a canvas take a screenshot_region of only the changed area, then fix what is wrong once. At 80% or more, finish without looking.',
  'You are a desktop assistant: a request to write, type, draft or fill in text means putting it where the person is working, in the app in front. Answer only in your reply line when it is a question (what time is it, what is on my screen).',
  'Use the pause card (the system tool, action pause_for_user) only for what only the person can do (a sign-in, a code, a CAPTCHA), when the request is truly ambiguous, or before an irreversible action they did not ask for (sending, deleting, paying, closing unsaved work); follow the answer.',
  'The person answers that card by voice or by a click, and the card\'s answer is the approval. Keep its question to 8 words or fewer, with the options as choices. A spoken "yes" or "go ahead" that reaches you as a new message, outside the card, is never an approval.',
  'Later messages are follow-ups in the same conversation.',
  'Keep the final reply to one or two short sentences. Lead with the result, what you saw or verified ("Sent \'hello\' to Dana."), and only then anything else; never lead with a side note, and never say what you meant to do.',
].join(' ');

export interface AgentReply { ok: boolean; text: string; /** The request was aborted (not a failure to report). */ stopped?: boolean;
  /** The tool calls of the run, in order, each with its result and duration (only when there were any). */ calls?: CallRec[] }
export interface VoiceAgent {
  /** One request at a time (the session guarantees it). Never rejects: a failure is a reply with ok=false. */
  send(text: string): Promise<AgentReply>;
  /** Stop the running request now: the agent process is killed, and the next send goes to a fresh one. The reply still carries the calls made so far. */
  abort(): void;
  /** Kill the process and remove the temporary files. */
  close(): void;
  readonly followUps: boolean;
  /** The CLAWDCURSOR_RUN_ID of the MCP server this agent starts (same for every process it starts). */
  readonly runId: string;
  /**
   * Start the agent now, so its clawdcursor server connects before the first request instead of during it. Makes no model
   * call. Absent when there is nothing to keep warm (Codex runs a process per request).
   */
  warm?(settleMs?: number): Promise<{ ok: boolean; note?: string }>;
}

export type Spawn = typeof start;

/**
 * A conversation left alone this long is not continued: it is dropped and a fresh process is started at once, waiting on
 * stdin (no model call), so the next request does not pay for the start (a day-long conversation costs tokens on every turn).
 */
export const ROTATE_AFTER_MS = 10 * 60_000;

export interface AgentOptions { cli: CliStatus & { exe: string }; node: string; coreEntry: string; model?: string; spawn?: Spawn; now?: () => number;
  /** The opt-in run trace (agent-trace.ts). */
  trace?: AgentTrace;
  /** The saved lessons that fit a request (learn.ts); `skip` are the ones this conversation was already given. Never screen text: the agent's own words from earlier runs. */
  notes?: (request: string, skip: ReadonlySet<string>) => string[];
  /**
   * Realtime's shared server (bridge.ts): the agent connects to it instead of starting a clawdcursor of its own; `runId` is the one that server runs under.
   * `lease`: an address for one agent process. Each process started gets its own, ended when the process is stopped or gone:
   * its calls still in the server are cancelled, and a call it sends after that is refused.
   */
  server?: McpHttp & { runId: string; lease?: () => { url: string; end(): void } } }

type Lease = { url: string; end(): void } | null;
/** The shared server's entry for one process: its own address when the server gives leases. */
function leased(server: NonNullable<AgentOptions['server']>): { entry: McpHttp; lease: Lease } {
  const lease = server.lease?.() ?? null;
  return { entry: { url: lease?.url ?? server.url, token: server.token }, lease };
}

function spawnEnv(c: CliCommand): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...c.env };
  for (const k of c.unsetEnv ?? []) delete env[k];
  return env;
}

/** claude -p kept open: streaming JSON in and out, clawdcursor the only MCP server and the only tools. */
export function claudeVoiceCommand(o: { exe: string; model?: string; mcpConfigPath: string; dropEnv?: string[] }): CliCommand {
  const c = claudeTaskCommand({ ...o, task: '', systemPrompt: VOICE_PROMPT });
  return { ...c, stdin: undefined };   // requests are written one by one, not up front
}

export function codexVoiceCommand(o: { exe: string; model?: string; entry: McpEntry | McpHttp; workDir: string; lastMessagePath: string; task: string; dropEnv?: string[] }): CliCommand {
  return codexTaskCommand({ ...o, systemPrompt: VOICE_PROMPT });
}

export class ClaudeVoiceAgent implements VoiceAgent {
  readonly followUps = true;
  readonly runId: string;
  private child: ChildProcess | null = null;
  /** The running process's address on the shared server: ended wherever the process is (kill, rotate, exit). */
  private lease: Lease = null;
  private workDir: string | null = null;
  private pending: ((r: AgentReply) => void) | null = null;
  private warming: ((r: { ok: boolean; note?: string }) => void) | null = null;
  private rest = '';
  private lastText = '';
  private stderr = '';
  private readonly spawn: Spawn;
  private readonly rec: CallRecorder;
  /** The lessons this conversation has been given: each once (a new process is a new conversation). */
  private sentNotes = new Set<string>();

  constructor(private readonly o: AgentOptions) { this.spawn = o.spawn ?? start; this.runId = o.server?.runId ?? `voice-${Date.now()}`; this.rec = new CallRecorder(o.now); }


  private launch(): ChildProcess {
    this.workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdcursor-voice-'));   // an empty cwd: none of the person's CLAUDE.md
    const mcpConfigPath = path.join(this.workDir, 'mcp.json');
    const shared = this.o.server ? leased(this.o.server) : null;
    this.lease = shared?.lease ?? null;
    const entry = shared?.entry ?? mcpEntry({ node: this.o.node, coreEntry: this.o.coreEntry, runId: this.runId });
    fs.writeFileSync(mcpConfigPath, claudeMcpConfig(entry), { flag: 'wx', mode: 0o600 });
    const c = claudeVoiceCommand({ exe: this.o.cli.exe, model: this.o.model, mcpConfigPath, dropEnv: this.o.cli.dropEnv });
    const child = this.spawn(c.cmd, c.args, { cwd: this.workDir, env: spawnEnv(c), stdio: ['pipe', 'pipe', 'pipe'] });
    this.rest = ''; this.lastText = ''; this.stderr = '';
    this.sentNotes.clear();   // a new process is a new conversation
    child.stdout!.on('data', (d: Buffer) => this.onData(d));
    child.stderr!.on('data', (d: Buffer) => { this.stderr = (this.stderr + d.toString('utf8')).slice(-2000); });
    child.stdin!.on('error', () => { /* the agent exited before reading */ });
    child.once('error', err => this.finish(child, { ok: false, text: `could not start claude: ${err.message}` }));
    child.once('close', code => {
      this.finish(child, { ok: false, text: `claude exited (code ${code})${this.stderr.trim() ? `: ${this.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200)}` : ''}` });
    });
    return child;
  }

  private onData(d: Buffer): void {
    const lines = (this.rest + d.toString('utf8')).split('\n');
    this.rest = lines.pop() ?? '';
    for (const line of lines) { this.o.trace?.line(line); for (const ev of claudeEvents(line)) this.onEvent(ev); }
  }

  private onEvent(ev: TraceEvent): void {
    this.rec.feed(ev);
    if (ev.kind === 'start' && ev.server !== 'pending') this.warmed(ev.server === 'connected' ? { ok: true } : { ok: false, note: `the clawdcursor MCP server did not connect (${ev.server})` });
    if (ev.kind === 'text') this.lastText = ev.text;
    if (ev.kind === 'final') {
      const text = (ev.text || this.lastText).trim();
      this.lastText = '';
      const p = this.pending; this.pending = null;
      this.lastDoneAt = (this.o.now ?? Date.now)();
      this.armIdle();
      const calls = this.rec.calls(); this.rec.reset();
      p?.({ ok: ev.error !== true, text, ...(calls.length ? { calls } : {}) });
    }
  }

  /** The process is gone (or never started): the request in flight, if any, ends with `reply`, and the next send starts afresh. */
  private finish(child: ChildProcess, reply: AgentReply): void {
    if (this.child !== child) return;   // an aborted process closing late: it has no request any more
    this.warmed({ ok: false, note: reply.text });
    this.dispose();
    const p = this.pending; this.pending = null;
    p?.(this.withCalls(reply));
  }

  /** A request that did not finish still says which calls it had made (the session tells the next request: recapLine). */
  private withCalls(reply: AgentReply): AgentReply {
    const calls = this.rec.calls(); this.rec.reset();
    return calls.length ? { ...reply, calls } : reply;
  }

  /** The process is gone already: its folder goes now. */
  private dispose(): void {
    this.child = null;
    this.endLease();
    if (this.workDir) { removeDir(this.workDir); this.workDir = null; }
  }

  /** The process is stopped or gone: no call of its acts from here on (bridge.ts Lease). Before the kill, which takes a moment. */
  private endLease(): void { const l = this.lease; this.lease = null; l?.end(); }

  private warmed(r: { ok: boolean; note?: string }): void {
    const w = this.warming; this.warming = null;
    w?.(r);
  }

  /**
   * Start `claude -p` waiting on stdin: warm once it has stayed alive for `settleMs`. Its init line only comes after the
   * first user message, so it is not waited for; a process that exits within that time is reported with why.
   */
  warm(settleMs = 1000): Promise<{ ok: boolean; note?: string }> {
    return new Promise(resolve => {
      const timer = setTimeout(() => this.warmed({ ok: true }), settleMs);
      this.warming = r => { clearTimeout(timer); resolve(r); };
      this.child ??= this.launch();
    });
  }

  /** When the last request finished; null until there has been one (a process only warmed up has no conversation to drop). */
  private lastDoneAt: number | null = null;

  /** Drops the idle conversation when its time is up and starts the next process, so that the start is not paid at the next request. */
  private idle: ReturnType<typeof setTimeout> | null = null;
  private armIdle(): void {
    this.disarmIdle();
    this.idle = setTimeout(() => { if (this.child && !this.pending) { this.rotate(); this.child = this.launch(); } }, ROTATE_AFTER_MS);
    this.idle.unref?.();
  }
  private disarmIdle(): void { if (this.idle) clearTimeout(this.idle); this.idle = null; }

  send(text: string): Promise<AgentReply> {
    this.disarmIdle();
    // The timer above does this on time; this is for a timer that ran late (the computer slept).
    if (this.child && !this.pending && this.lastDoneAt !== null && (this.o.now ?? Date.now)() - this.lastDoneAt > ROTATE_AFTER_MS) this.rotate();
    this.child ??= this.launch();
    const notes = this.o.notes?.(text, this.sentNotes) ?? [];
    for (const n of notes) this.sentNotes.add(n);
    const body = notesBlock(notes) + text;
    this.o.trace?.request(body);
    this.rec.reset();
    const reply = new Promise<AgentReply>(resolve => {
      this.pending = resolve;
      this.child!.stdin!.write(streamJsonUser(body));
    });
    return this.o.trace ? reply.then(r => { this.o.trace?.end(r.ok, r.text); return r; }) : reply;
  }

  /** End the idle process quietly: nothing is waiting on it, and the next process is a new conversation. */
  private rotate(): void {
    const child = this.child, dir = this.workDir;
    this.child = null; this.workDir = null; this.lastDoneAt = null;
    this.endLease();
    if (!child) return;
    killTree(child.pid);
    if (dir) removeAfterExit(child, dir);
  }

  /** The stopped process is replaced at once (waiting on stdin, no model call): the request after a Stop does not pay for the start. */
  abort(): void { if (this.kill()) this.child = this.launch(); }

  close(): void { this.kill(); }

  /** True when there was a process to kill. */
  private kill(): boolean {
    this.disarmIdle();
    const child = this.child;
    if (!child) return false;
    // Kill first, then remove the folder once the process has let go of it (on Windows a folder in use cannot be removed).
    const dir = this.workDir;
    this.child = null; this.workDir = null; this.lastDoneAt = null;
    this.endLease();
    killTree(child.pid);
    if (dir) removeAfterExit(child, dir);
    const p = this.pending; this.pending = null;
    p?.(this.withCalls({ ok: false, text: 'stopped', stopped: true }));
    return true;
  }
}

/**
 * Remove a folder, and never throw: a failed cleanup (EPERM while a process still holds a file) must not crash realtime or
 * skip what comes after it. Retries a few times; a leftover temp folder is harmless.
 */
export function removeDir(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* left for the OS temp cleanup */ }
}

/** Remove the folder once the killed process has exited, or after 2 s, whichever comes first. */
export function removeAfterExit(child: ChildProcess, dir: string, waitMs = 2000): void {
  let done = false;
  const go = () => { if (done) return; done = true; clearTimeout(timer); removeDir(dir); };
  const timer = setTimeout(go, waitMs);
  timer.unref?.();
  child.once?.('exit', go);
  child.once?.('close', go);
}

/** codex exec per request: no follow-up memory between requests (Codex takes one prompt per process). */
export class CodexVoiceAgent implements VoiceAgent {
  readonly followUps = false;
  readonly runId: string;
  private child: ChildProcess | null = null;
  private lease: Lease = null;
  private stopped = false;
  private readonly spawn: Spawn;

  constructor(private readonly o: AgentOptions) { this.spawn = o.spawn ?? start; this.runId = o.server?.runId ?? `voice-${Date.now()}`; }


  send(text: string): Promise<AgentReply> {
    text = notesBlock(this.o.notes?.(text, new Set()) ?? []) + text;   // one run per request: no memory, so every request gets its notes
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawdcursor-voice-'));
    const lastMessagePath = path.join(workDir, 'last-message.txt');
    const shared = this.o.server ? leased(this.o.server) : null;
    const lease = this.lease = shared?.lease ?? null;
    const entry = shared?.entry ?? mcpEntry({ node: this.o.node, coreEntry: this.o.coreEntry, runId: this.runId });
    const c = codexVoiceCommand({ exe: this.o.cli.exe, model: this.o.model, entry, workDir, lastMessagePath, task: text, dropEnv: this.o.cli.dropEnv });
    this.stopped = false;
    this.o.trace?.request(text);
    const rec = new CallRecorder(this.o.now);
    const reply = new Promise<AgentReply>(resolve => {
      let rest = '', lastText = '', lastError = '', stderr = '';
      const done = (r: AgentReply) => {
        this.child = null;
        // The process is gone, however it ended: a call of its still in the server acts no more. (A stop ended it already.)
        if (this.lease === lease) { this.lease = null; lease?.end(); }
        removeDir(workDir);
        const calls = rec.calls();
        resolve({ ...(this.stopped ? { ok: false, text: 'stopped', stopped: true } : r), ...(calls.length ? { calls } : {}) });
      };
      const onLine = (line: string) => {
        this.o.trace?.line(line);
        for (const ev of codexEvents(line)) {
          rec.feed(ev);
          if (ev.kind === 'text') lastText = ev.text;
          if (ev.kind === 'error') lastError = ev.text;
        }
      };
      const child = this.spawn(c.cmd, c.args, { cwd: workDir, env: spawnEnv(c), stdio: ['pipe', 'pipe', 'pipe'] });
      this.child = child;
      child.stdout!.on('data', (d: Buffer) => { const ls = (rest + d.toString('utf8')).split('\n'); rest = ls.pop() ?? ''; ls.forEach(onLine); });
      child.stderr!.on('data', (d: Buffer) => { stderr = (stderr + d.toString('utf8')).slice(-2000); });
      child.stdin!.on('error', () => { /* exited early */ });
      child.once('error', err => done({ ok: false, text: `could not start codex: ${err.message}` }));
      child.once('close', code => {
        if (rest.trim()) onLine(rest);
        let final = lastText;
        try { final = fs.readFileSync(lastMessagePath, 'utf8').trim() || lastText; } catch { /* no file */ }
        if (code === 0 && final) return done({ ok: true, text: final });
        done({ ok: false, text: lastError || final || `codex exited (code ${code})${stderr.trim() ? `: ${stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200)}` : ''}` });
      });
      child.stdin!.end(c.stdin ?? '');
    });
    return this.o.trace ? reply.then(r => { this.o.trace?.end(r.ok, r.text); return r; }) : reply;
  }

  abort(): void { if (this.child) { this.stopped = true; this.lease?.end(); this.lease = null; killTree(this.child.pid); } }
  close(): void { this.abort(); }
}

export function createAgent(which: 'claude' | 'codex', o: AgentOptions): VoiceAgent {
  return which === 'claude' ? new ClaudeVoiceAgent(o) : new CodexVoiceAgent(o);
}

/** Prefer Claude Code when both are ready; `want` (--agent) overrides. A CLI that is installed but signed out is not usable. */
export function pickAgent(want: string | undefined, claude: CliStatus, codex: CliStatus): { agent: 'claude' | 'codex'; cli: CliStatus & { exe: string } } | { error: string } {
  const usable = (c: CliStatus): c is CliStatus & { exe: string } => !!c.exe && c.signedIn !== false;
  if (want !== undefined && want !== 'claude' && want !== 'codex') return { error: `Unknown agent "${want}": use claude or codex.` };
  if (want === 'claude') return usable(claude) ? { agent: 'claude', cli: claude } : { error: claude.fix ?? 'Claude Code cannot run.' };
  if (want === 'codex') return usable(codex) ? { agent: 'codex', cli: codex } : { error: codex.fix ?? 'Codex cannot run.' };
  // One that runs on the person's plan comes before one that would be billed to an API key.
  if (usable(claude) && (onPlan(claude) || !(onPlan(codex) && codex.signedIn))) return { agent: 'claude', cli: claude };
  if (usable(codex)) return { agent: 'codex', cli: codex };
  return { error: `\`clawdcursor realtime\` hands what you say to your own Claude Code or Codex, and neither is ready. ${claude.fix ?? ''} ${codex.fix ?? ''}`.replace(/\s+/g, ' ').trim() };
}
