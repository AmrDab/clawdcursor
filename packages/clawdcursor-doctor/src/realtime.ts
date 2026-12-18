/**
 * The realtime step of `clawdcursor doctor --setup`: which agent and model `clawdcursor realtime` uses. Saved in
 * <data dir>/realtime.json; `clawdcursor realtime --agent/--model` override it for one run.
 */
import * as fs from 'fs';
import * as path from 'path';

/** The parts of clawdcursor-agent this step uses. */
export interface RealtimeApi {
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
  return s.ok ? `on (2.5 s of speech decoded in ${s.ms} ms, limit ${limit} ms)` : `off: this PC is too slow for it (2.5 s of speech took ${s.ms} ms to decode, limit ${limit} ms); tap the hotkey instead`;
}

/** The saved file as it is on disk, so keys this step does not know survive; `fallback` when it cannot be read. */
function rawConfig(file: string, fallback: object): Record<string, unknown> {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (c && typeof c === 'object' && !Array.isArray(c)) return c as Record<string, unknown>;
  } catch { /* none yet, or unreadable: start from what the add-on read */ }
  return { ...fallback };
}

export async function realtimeStep(api: RealtimeApi, dataDir: string, io: RealtimeIo): Promise<void> {
  io.out('');
  io.out(`Realtime (clawdcursor realtime): ${describeRealtime(api, dataDir)}`);
  const wake = describeWake(api, dataDir);
  if (wake) io.out(`  Wake word ("hey realtime"): ${wake}`);
  if (!io.isTTY) { io.out('  Change it in a terminal with `clawdcursor doctor --setup`.'); return; }
  if (!/^y(es)?$/i.test(await io.ask('Change it? [y/N] '))) return;

  const cur = api.readRealtimeConfig(dataDir);
  const defAgent = cur.agent === 'codex' ? 2 : 1;
  const a = Number((await io.ask(`  Agent: 1) ${AGENTS.claude}  2) ${AGENTS.codex} [${defAgent}]: `)) || defAgent);
  const agent: 'claude' | 'codex' = a === 2 ? 'codex' : 'claude';
  // Everything else in the file (wake, mic, speech, speechAuto, any key a newer build adds) is the pill menu's: keep it.
  const next: Record<string, unknown> = { ...rawConfig(api.realtimeConfigPath(dataDir), cur), agent };
  delete next.model;
  if (agent === 'claude') {
    const models = api.CLAUDE_MODELS;
    const keep = cur.agent === 'claude' && cur.model ? models.findIndex(m => m.alias === cur.model) + 2 : 1;
    io.out('  Model: 1) Claude Code\'s own default' + models.map((m, i) => `  ${i + 2}) ${m.label}`).join(''));
    const n = Number((await io.ask(`  Model [${keep > 1 ? keep : 1}]: `)) || (keep > 1 ? keep : 1));
    if (n >= 2 && n <= models.length + 1) next.model = models[n - 2].alias;
  }
  const file = api.realtimeConfigPath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  io.out(`  Saved: ${describeRealtime(api, dataDir)}.`);
}
