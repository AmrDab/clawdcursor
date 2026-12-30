/** Is Claude Code / Codex installed here, and signed in? Asked of the CLIs themselves; nothing is changed unless the person signs in (signIn). */
import { execFile, spawn } from 'child_process';
import * as os from 'os';
import * as readline from 'readline';
import { codexAppBinary, findShim, hostSessionEnv, start, which } from './hosts';

export interface CliStatus {
  id: 'claude' | 'codex';
  /** The native binary, when there is one. */
  exe: string | null;
  version: string | null;
  /** true / false when the CLI said; null when it could not be asked. */
  signedIn: boolean | null;
  /** How it is signed in, as the CLI reports it (e.g. "claude.ai, max" or "Logged in using ChatGPT"). Never the account's email. */
  detail: string | null;
  /** The one-line next step when it cannot run a task. */
  fix: string | null;
  /**
   * Credentials set in this environment (names only, of CLAUDE_KEY_ENV or CODEX_KEY_ENV) that the CLI would use in place
   * of its own sign-in, although it is signed in to a plan without them: the agent is started without these, so it runs on
   * the person's plan and not on that API account. Unset when there are none, or when the sign-in is not there to fall back on.
   */
  dropEnv?: string[];
  /** The credentials in the environment it does run on (names only), because it is not signed in to a plan. */
  keyEnv?: string[];
  /** Its own sign-in is an API key, not a plan: requests are billed to that key's account. */
  keyLogin?: boolean;
}

/** Credentials Claude Code takes from the environment ahead of its own sign-in. */
export const CLAUDE_KEY_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
/** The same for `codex exec`. */
export const CODEX_KEY_ENV = ['CODEX_API_KEY'];

/** Run a program by argument array (no shell) and return what it printed; null when it is missing or timed out. */
export function capture(cmd: string, args: string[], o: { unsetEnv?: string[]; timeoutMs?: number } = {}): Promise<{ code: number; out: string; stdout: string } | null> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of o.unsetEnv ?? []) delete env[k];
  return new Promise(resolve => {
    execFile(cmd, args, { env, timeout: o.timeoutMs ?? 20_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, cwd: os.tmpdir(), shell: false }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: unknown; killed?: boolean }) | null;
      if (e && (typeof e.code === 'string' || e.killed)) return resolve(null);   // not found, or timed out
      resolve({ code: e ? Number(e.code ?? 1) : 0, out: `${stdout ?? ''}${stderr ?? ''}`, stdout: `${stdout ?? ''}` });
    });
  });
}

/** `claude auth status --json` -> signed in, and how (auth method, subscription when it reports one). */
export function parseClaudeAuth(out: string): { signedIn: boolean | null; detail: string | null; /** Signed in to a Claude plan (claude.ai), not by a key or token. */ plan?: boolean;
  /** What it runs on is an API key. */ key?: boolean } {
  const start = out.indexOf('{');
  if (start < 0) return { signedIn: null, detail: null };
  try {
    const s = JSON.parse(out.slice(start)) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string; apiProvider?: string };
    const detail = [s.authMethod, s.subscriptionType ? `${s.subscriptionType} subscription` : null, s.apiProvider && s.apiProvider !== 'firstParty' ? s.apiProvider : null]
      .filter(Boolean).join(', ');
    return { signedIn: s.loggedIn === true, detail: detail || null, ...(s.loggedIn === true && s.authMethod === 'claude.ai' ? { plan: true } : {}),
      ...(s.loggedIn === true && /api.?key/i.test(s.authMethod ?? '') ? { key: true } : {}) };
  } catch { return { signedIn: null, detail: null }; }
}

/**
 * With a key or token in the environment, `claude auth status` reports the key ("api_key") and says nothing of the sign-in
 * behind it. So it is asked a second time without them (`own`): signed in to a plan there, the key is what gets dropped
 * (`dropEnv`) and the sign-in is what is reported; otherwise the environment is left alone and the key is what it runs on.
 */
export function claudeAuthOf(keys: string[], withEnv: ReturnType<typeof parseClaudeAuth>, own: ReturnType<typeof parseClaudeAuth> | null): Pick<CliStatus, 'signedIn' | 'detail' | 'dropEnv' | 'keyEnv' | 'keyLogin'> {
  if (!keys.length) return { signedIn: withEnv.signedIn, detail: withEnv.detail, ...(withEnv.key ? { keyLogin: true } : {}) };
  if (own?.plan) return { signedIn: true, detail: own.detail, dropEnv: keys };
  return { signedIn: withEnv.signedIn, detail: withEnv.detail, keyEnv: keys };
}

export const agentName = (c: { id: 'claude' | 'codex' }): string => (c.id === 'claude' ? 'Claude Code' : 'Codex');

/** One line for the start of realtime: the sign-in the agent runs on. Null when that is not known, or when it is a key (keyUse: that is asked, not said). */
export function claudeAuthLine(c: CliStatus): string | null {
  if (c.signedIn !== true || keyUse(c)) return null;
  if (c.dropEnv?.length) return `${agentName(c)} runs on your sign-in${c.id === 'claude' && c.detail ? ` (${c.detail})` : ''}: ${c.dropEnv.join(' and ')} in the environment ${c.dropEnv.length > 1 ? 'are' : 'is'} not passed to it.`;
  return c.id === 'claude' && c.detail ? `Claude Code runs on your sign-in (${c.detail}).` : null;
}

/** The API key this CLI would run on in place of a plan, in words (names only, never a value). Null when it runs on the person's plan. */
export function keyUse(c: CliStatus): string | null {
  if (c.keyEnv?.length) return `${c.keyEnv.join(' and ')} from the environment`;
  return c.keyLogin ? 'the API key it is signed in with' : null;
}

/** Set to 1: an agent that is on an API key runs without the question (for a script, or a person who means to pay by key). */
export const ALLOW_KEY_ENV = 'CLAWDCURSOR_ALLOW_API_KEY';
export const keyAllowed = (env: NodeJS.ProcessEnv = process.env): boolean => env[ALLOW_KEY_ENV] === '1';

/** It can run on the person's plan as it is: installed, not signed out, not on an API key. */
export const onPlan = (c: CliStatus): boolean => !!c.exe && c.signedIn !== false && !keyUse(c);

export interface AgentGateIo { isTTY: boolean; ask(question: string): Promise<string>; out(line: string): void; env?: NodeJS.ProcessEnv;
  /** The other agent, when it is ready (onPlan): offered in place of this one. */ other?: CliStatus;
  /** The command that runs on the other one, for when there is no terminal to ask in. */ otherCommand?: string;
  /** Test hook: the sign-in (signIn). */ signIn?(c: CliStatus): Promise<CliStatus> }

export function askLine(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, a => { rl.close(); resolve(a); }));
}

/** The CLI's own sign-in command. The keys in the environment are left out: they are not what the person signs in with. */
export function signInCommand(c: CliStatus): { args: string[]; unsetEnv: string[] } {
  return c.id === 'claude' ? { args: ['auth', 'login'], unsetEnv: [...hostSessionEnv(), ...CLAUDE_KEY_ENV] } : { args: ['login'], unsetEnv: CODEX_KEY_ENV };
}

/**
 * Sign in with the CLI's own command, in this terminal: it opens the browser and the person signs in there. clawdcursor
 * reads nothing of it; the CLI is asked again afterwards. With a `signal` (the pill's menu) it runs without the terminal,
 * which realtime is using, and an abort ends it.
 */
export async function signIn(c: CliStatus, signal?: AbortSignal): Promise<CliStatus> {
  const { args, unsetEnv } = signInCommand(c);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of unsetEnv) delete env[k];
  await new Promise<void>(resolve => {
    if (signal?.aborted) { resolve(); return; }
    const child = signal ? start(c.exe!, args, { env, stdio: 'ignore', cwd: os.tmpdir() }) : spawn(c.exe!, args, { env, stdio: 'inherit', cwd: os.tmpdir(), shell: false });
    const stop = () => { child.kill(); };   // the CLI alone: the browser it opened may be its child, with the person's tabs in it
    signal?.addEventListener('abort', stop, { once: true });
    const done = () => { signal?.removeEventListener('abort', stop); resolve(); };
    child.once('error', done);
    child.once('close', done);
  });
  return c.id === 'claude' ? detectClaude() : detectCodex();
}

/**
 * The agent to run on, settled before any request. Ready (onPlan): itself, with no question. Signed out, or on an API key that
 * is billed per request: the person is asked in the terminal (sign in now, use the other agent, use the key, stop), and
 * anything that is not one of the choices stops. The key takes the word "key", never a number: a stray digit must not start
 * billing. With no terminal to ask in nothing runs, unless ALLOW_KEY_ENV is set. Null: stop;
 * what to do next has been said.
 */
export async function settleAgent(c: CliStatus, io: AgentGateIo): Promise<CliStatus | null> {
  if (onPlan(c)) return c;
  const name = agentName(c);
  const key = c.signedIn === false ? null : keyUse(c);
  const how = c.id === 'claude' ? 'run `claude auth login`' : 'run `codex login` and sign in with your plan';
  const billed = "requests are billed to that key's account";
  if (key && keyAllowed(io.env)) { io.out(`${name} runs on ${key} (${ALLOW_KEY_ENV} is set): ${billed}.`); return c; }
  const what = key ? `${name} is not signed in to a plan. It would run on ${key}.` : `${name} is not signed in.`;
  if (!io.isTTY) {
    io.out(`${what} Nothing was run${key ? ', so nothing was billed' : ''}. To use your plan, ${how}.${key ? ` To run on the key, set ${ALLOW_KEY_ENV}=1.` : ''}`
      + (io.other && io.otherCommand ? ` Or use ${agentName(io.other)}, which is signed in: \`${io.otherCommand}\`.` : ''));
    return null;
  }
  io.out(what);
  const ways: { text: string; does: 'sign in' | 'other' | 'stop' }[] = [
    { text: `Sign in to ${name} now, to use your plan (opens your browser).`, does: 'sign in' },
    ...(io.other ? [{ text: `Use ${agentName(io.other)} instead: it is signed in.`, does: 'other' as const }] : []),
    { text: 'Stop.', does: 'stop' },
  ];
  ways.forEach((w, i) => io.out(`  ${i + 1}. ${w.text}`));
  if (key) io.out(`  Or type "key" to use the key: ${billed}.`);
  const answer = (await io.ask(`Type a number from 1 to ${ways.length}${key ? ', or key' : ''}, then Enter [1]: `)).trim() || '1';
  const way = key && /^"?key"?$/i.test(answer) ? 'key' : /^\d+$/.test(answer) ? ways[Number(answer) - 1]?.does : undefined;
  if (way === 'other') return io.other!;
  if (way === 'key') { io.out(`Using the key: ${billed}. Set ${ALLOW_KEY_ENV}=1 to skip this question.`); return c; }
  if (way === 'sign in') {
    const now = await (io.signIn ?? signIn)(c);
    if (onPlan(now)) { io.out(`Signed in to ${name}.`); return now; }
    io.out('The sign-in did not finish.');
    return settleAgent({ ...now, exe: now.exe ?? c.exe }, io);
  }
  io.out(`Stopped. Nothing was run${key ? ', so nothing was billed' : ''}. Choose the agent and model with \`clawdcursor doctor\`.`);
  return null;
}

/** A model to choose from: what the CLI's --model takes, how it is named to the person, and a word on it. */
export interface ModelChoice { alias: string; label: string; hint?: string }

/** The models in `codex debug models`, in Codex's own order (most capable first); the ones it hides are left out. [] when it is not that. */
export function parseCodexModels(json: string): ModelChoice[] {
  try {
    const { models } = JSON.parse(json) as { models?: { slug?: unknown; display_name?: unknown; description?: unknown; visibility?: unknown; priority?: unknown }[] };
    return (models ?? [])
      .filter(m => m.visibility === 'list' && typeof m.slug === 'string' && /^[a-z0-9][a-z0-9._-]{0,60}$/.test(m.slug))
      .sort((a, b) => Number(a.priority ?? 99) - Number(b.priority ?? 99))
      .slice(0, 8)   // the rest are older generations; any name can still be typed in doctor
      .map(m => ({ alias: m.slug as string, label: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug as string,
        ...(typeof m.description === 'string' && m.description ? { hint: m.description } : {}) }));
  } catch { return []; }
}

/** What Codex offers this person now (it refreshes its list, which takes some seconds), else the list built into it. */
export async function codexModels(c: CliStatus): Promise<ModelChoice[]> {
  if (!c.exe) return [];
  const now = parseCodexModels((await capture(c.exe, ['debug', 'models']))?.stdout ?? '');
  return now.length ? now : parseCodexModels((await capture(c.exe, ['debug', 'models', '--bundled']))?.stdout ?? '');
}

export async function detectClaude(): Promise<CliStatus> {
  const exe = which('claude');
  if (!exe) {
    const shim = findShim('claude');
    return { id: 'claude', exe: null, version: null, signedIn: null, detail: null,
      fix: shim ? `Only an npm launcher (${shim}) was found: run \`claude install\` once for the native build.`
        : 'Claude Code is not installed: install it (https://claude.com/claude-code), then run `claude` once and sign in.' };
  }
  const unsetEnv = hostSessionEnv();
  const keys = CLAUDE_KEY_ENV.filter(k => process.env[k] && !unsetEnv.includes(k));
  const [v, auth, own] = await Promise.all([capture(exe, ['--version'], { unsetEnv }), capture(exe, ['auth', 'status', '--json'], { unsetEnv }),
    keys.length ? capture(exe, ['auth', 'status', '--json'], { unsetEnv: [...unsetEnv, ...keys] }) : null]);
  const a = claudeAuthOf(keys, auth ? parseClaudeAuth(auth.out) : { signedIn: null, detail: null }, own ? parseClaudeAuth(own.out) : null);
  return { id: 'claude', exe, version: v?.out.trim().split('\n')[0] || null, ...a,
    fix: a.signedIn === false ? 'Claude Code is not signed in: run `claude` once and sign in.' : null };
}

/** `codex login status` prints one line such as "Logged in using ChatGPT", and exits non-zero when it is not. */
export function parseCodexLogin(r: { code: number; out: string } | null): { signedIn: boolean | null; detail: string | null; /** Signed in with an API key, not a ChatGPT plan. */ key?: boolean } {
  if (!r) return { signedIn: null, detail: null };
  const line = r.out.split('\n').map(l => l.trim()).find(l => /logged in|not logged/i.test(l)) ?? null;
  const signedIn = r.code === 0 && !!line && !/not logged/i.test(line);
  if (!signedIn) return { signedIn, detail: null };
  // "Logged in using an API key - sk-...": the line is cut at the words, so no part of the key is kept or shown.
  const key = /api key/i.exec(line!);
  return key ? { signedIn, detail: line!.slice(0, key.index + key[0].length), key: true } : { signedIn, detail: line };
}

/**
 * CODEX_API_KEY in the environment is what `codex exec` runs on, whatever the sign-in. Signed in to a ChatGPT plan: the
 * key is dropped (`dropEnv`). Signed in with an API key: that is what it runs on (`keyLogin`, or `keyEnv` for the one in the environment).
 * When Codex could not say how it is signed in, the key in the environment is what it may run on: asked, not assumed away.
 */
export function codexAuthOf(keys: string[], l: ReturnType<typeof parseCodexLogin>): Pick<CliStatus, 'signedIn' | 'detail' | 'dropEnv' | 'keyEnv' | 'keyLogin'> {
  const base = { signedIn: l.signedIn, detail: l.detail };
  if (l.signedIn !== true) return l.signedIn === null && keys.length ? { ...base, keyEnv: keys } : base;
  if (!l.key) return keys.length ? { ...base, dropEnv: keys } : base;
  return keys.length ? { ...base, keyEnv: keys } : { ...base, keyLogin: true };
}

export async function detectCodex(): Promise<CliStatus> {
  const exe = which('codex') ?? codexAppBinary();
  if (!exe) {
    const shim = findShim('codex');
    return { id: 'codex', exe: null, version: null, signedIn: null, detail: null,
      fix: shim ? `Only an npm launcher (${shim}) was found: install the native Codex CLI or the Codex app.`
        : 'Codex is not installed: install the Codex CLI, then run `codex login`.' };
  }
  const [v, login] = await Promise.all([capture(exe, ['--version']), capture(exe, ['login', 'status'])]);
  const l = codexAuthOf(CODEX_KEY_ENV.filter(k => process.env[k]), parseCodexLogin(login));
  return { id: 'codex', exe, version: v?.out.trim().split('\n')[0] || null, ...l,
    fix: l.signedIn === false ? 'Codex is not signed in: run `codex login`.' : null };
}
