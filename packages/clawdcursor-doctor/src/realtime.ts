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
}
export interface RealtimeIo { ask(question: string): Promise<string>; out(line: string): void; isTTY: boolean }

const AGENTS = { claude: 'Claude Code', codex: 'Codex' } as const;

export function describeRealtime(api: RealtimeApi, dataDir: string): string {
  const c = api.readRealtimeConfig(dataDir);
  if (!c.agent) return 'not chosen: Claude Code when it is installed (else Codex), on its default model';
  return `${AGENTS[c.agent]}, ${c.model ? api.modelLabel(c.model) : 'its default model'}`;
}

export async function realtimeStep(api: RealtimeApi, dataDir: string, io: RealtimeIo): Promise<void> {
  io.out('');
  io.out(`Realtime (clawdcursor realtime): ${describeRealtime(api, dataDir)}`);
  if (!io.isTTY) { io.out('  Change it in a terminal with `clawdcursor doctor --setup`.'); return; }
  if (!/^y(es)?$/i.test(await io.ask('Change it? [y/N] '))) return;

  const cur = api.readRealtimeConfig(dataDir);
  const defAgent = cur.agent === 'codex' ? 2 : 1;
  const a = Number((await io.ask(`  Agent: 1) ${AGENTS.claude}  2) ${AGENTS.codex} [${defAgent}]: `)) || defAgent);
  const agent: 'claude' | 'codex' = a === 2 ? 'codex' : 'claude';
  const next: { agent: 'claude' | 'codex'; model?: string; hotkey?: string } = { ...(cur.hotkey ? { hotkey: cur.hotkey } : {}), agent };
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
