/**
 * The realtime step of `clawdcursor doctor` (and of `doctor --setup`): connects the agent `clawdcursor realtime` uses (signs
 * the person in to it when needed) and picks its model. Saved in <data dir>/realtime.json; `clawdcursor realtime
 * --agent/--model` override it for one run.
 */
import * as fs from 'fs';
import * as path from 'path';

/** What the add-on found out about Claude Code or Codex (clawdcursor-agent's detect.ts). */
export interface CliStatus { id: 'claude' | 'codex'; exe: string | null; version: string | null; signedIn: boolean | null; detail: string | null; fix: string | null }
interface ModelChoice { alias: string; label: string; hint?: string }

/** The parts of clawdcursor-agent this step uses. */
export interface RealtimeApi {
  detectClaude(): Promise<CliStatus>;
  detectCodex(): Promise<CliStatus>;
  /** It runs on the person's plan as it is. */
  onPlan(c: CliStatus): boolean;
  /** The API key it would run on in place of a plan, in words; null when none. */
  keyUse(c: CliStatus): string | null;
  /** The CLI's own sign-in, in this terminal and the person's browser; what the CLI says afterwards. */
  signIn(c: CliStatus): Promise<CliStatus>;
  /** The models Codex offers; [] when it cannot say. */
  codexModels(c: CliStatus): Promise<ModelChoice[]>;
  readRealtimeConfig(dataDir: string): { agent?: 'claude' | 'codex'; model?: string; hotkey?: string };
  realtimeConfigPath(dataDir: string): string;
  modelLabel(model: string): string;
  CLAUDE_MODELS: { alias: string; label: string }[];
  /** What the last `clawdcursor realtime` start found about the wake word (a timed decode); absent in an older add-on. */
  readWakeStatus?(dataDir: string): { ok: boolean; ms: number } | null;
  WAKE_MAX_DECODE_MS?: number;
}
export interface RealtimeIo { ask(question: string): Promise<string>; out(line: string): void; isTTY: boolean }

const AGENTS = { claude: 'Claude Code', codex: 'Codex' } as const;

export function describeRealtime(api: RealtimeApi, dataDir: string): string {
  const c = api.readRealtimeConfig(dataDir);
  if (!c.agent) return 'not chosen: Claude Code when it is installed (else Codex), on its default model';
  return `${AGENTS[c.agent]}, ${c.model ? api.modelLabel(c.model) : 'its default model'}`;
}

/** The wake word runs on the speech model; whether this computer can afford it is timed at each start. */
export function describeWake(api: RealtimeApi, dataDir: string): string | null {
  if (!api.readWakeStatus) return null;
  const s = api.readWakeStatus(dataDir);
  if (!s) return 'not checked yet: realtime times a decode on this computer each time it starts';
  const limit = api.WAKE_MAX_DECODE_MS ?? 700;
  return s.ok ? `on (2 s of speech decoded in ${s.ms} ms, limit ${limit} ms)` : `off: this PC is too slow for it (2 s of speech took ${s.ms} ms to decode, limit ${limit} ms); tap the hotkey instead`;
}

/** The saved file as it is on disk, so keys this step does not know survive; `fallback` when it cannot be read. */
function rawConfig(file: string, fallback: object): Record<string, unknown> {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (c && typeof c === 'object' && !Array.isArray(c)) return c as Record<string, unknown>;
  } catch { /* none yet, or unreadable: start from what the add-on read */ }
  return { ...fallback };
}

/** One agent, as the person reads it: is it here, and is it signed in? */
function describeAgent(api: RealtimeApi, c: CliStatus): string {
  if (!c.exe) return 'not installed';
  if (c.signedIn === false) return 'not signed in';
  const key = api.keyUse(c);
  if (key) return `not signed in to a plan (it would run on ${key}, billed per request)`;
  return c.signedIn ? `ready, signed in${c.detail ? ` (${c.detail})` : ''}` : 'installed (it did not say whether it is signed in)';
}

/** A name to hand to the CLI's --model: a word, never a flag. */
const MODEL_NAME = /^[A-Za-z0-9][\w.:/[\]-]{0,99}$/;

/** The model question: a number from the list, a name typed as it is, or Enter for the one in use, which any other answer keeps too. Undefined: the agent's own default. */
async function askModel(name: string, models: ModelChoice[], current: string | undefined, io: RealtimeIo): Promise<string | undefined> {
  const width = Math.max(...models.map(m => m.label.length), 0);
  io.out('  Model:');
  io.out(`    1) ${name}'s own default`);
  models.forEach((m, i) => io.out(`    ${i + 2}) ${m.hint ? `${m.label.padEnd(width)}  ${m.hint}` : m.label}`));
  const at = models.findIndex(m => m.alias === current);
  const keep = current === undefined ? '1' : at >= 0 ? String(at + 2) : current;
  const answer = (await io.ask(`  Type a number, or the name of any other model it has [${keep}]: `)) || keep;
  if (answer === '1') return undefined;
  if (/^\d+$/.test(answer) && models[Number(answer) - 2]) return models[Number(answer) - 2].alias;
  const listed = models.find(m => [m.alias, m.label].some(n => n.toLowerCase() === answer.toLowerCase()));
  if (listed) return listed.alias;
  if (MODEL_NAME.test(answer) && !/^(y|yes|n|no|q|quit|\d+)$/i.test(answer)) return answer;
  io.out(`  That is not one of its models: keeping ${current ?? `${name}'s own default`}.`);
  return current;
}

export async function realtimeStep(api: RealtimeApi, dataDir: string, io: RealtimeIo): Promise<void> {
  io.out('');
  io.out(`🎙️  Realtime (clawdcursor realtime): ${describeRealtime(api, dataDir)}`);
  const wake = describeWake(api, dataDir);
  if (wake) io.out(`  Wake word ("hey realtime"): ${wake}`);
  if (!io.isTTY) { io.out('  Change it in a terminal with `clawdcursor doctor`.'); return; }

  const [claude, codex] = await Promise.all([api.detectClaude(), api.detectCodex()]);
  io.out(`  1) ${AGENTS.claude}: ${describeAgent(api, claude)}`);
  io.out(`  2) ${AGENTS.codex}: ${describeAgent(api, codex)}`);
  const cur = api.readRealtimeConfig(dataDir);
  // With nothing chosen, the same one realtime would take: ready on a plan, else on a key, else signed out; Claude Code first.
  const both = [claude, codex];
  const inUse = cur.agent ?? (both.find(c => api.onPlan(c)) ?? both.find(c => c.exe && c.signedIn !== false) ?? both.find(c => c.exe) ?? claude).id;
  const ready = api.onPlan(inUse === 'claude' ? claude : codex);
  const go = await io.ask(ready ? 'Change the agent or model? [y/N] ' : `${AGENTS[inUse]} is not ready for realtime. Set it up now? [Y/n] `);
  if (ready ? !/^y(es)?$/i.test(go) : /^no?$/i.test(go)) return;

  const defAgent = inUse === 'codex' ? 2 : 1;
  const a = (await io.ask(`  Agent, 1 or 2 [${defAgent}]: `)).trim() || String(defAgent);
  const agent = /^(1|claude( code)?)$/i.test(a) ? 'claude' : /^(2|codex)$/i.test(a) ? 'codex' : null;
  if (!agent) { io.out('  That is not 1 or 2. Nothing was changed.'); return; }
  let cli = agent === 'claude' ? claude : codex;
  if (!cli.exe) { io.out(`  ${cli.fix ?? `${AGENTS[agent]} is not installed.`} Then run \`clawdcursor doctor\` again. Nothing was changed.`); return; }
  if (!api.onPlan(cli) && !/^no?$/i.test(await io.ask(`  Sign in to ${AGENTS[agent]} now? It opens your browser. [Y/n] `))) {
    cli = await api.signIn(cli);
    io.out(api.onPlan(cli) ? `  Signed in to ${AGENTS[agent]}.` : `  The sign-in did not finish. Your choice is still saved: realtime asks again when it starts.`);
  }
  // Everything else in the file (wake, mic, speech, speechAuto, any key a newer build adds) is the pill menu's: keep it.
  const next: Record<string, unknown> = { ...rawConfig(api.realtimeConfigPath(dataDir), cur), agent };
  delete next.model;
  if (agent === 'codex') io.out('  Asking Codex for its models ...');
  const models = agent === 'claude' ? api.CLAUDE_MODELS : await api.codexModels(cli);
  const model = await askModel(AGENTS[agent], models, cur.agent === agent ? cur.model : undefined, io);
  if (model) next.model = model;
  const file = api.realtimeConfigPath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  io.out(`  Saved: ${describeRealtime(api, dataDir)}. Realtime uses it from its next start; while it runs, right-click the pill to change it.`);
}
