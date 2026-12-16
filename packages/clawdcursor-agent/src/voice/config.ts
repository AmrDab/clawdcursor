/**
 * Which agent and model `clawdcursor realtime` uses, saved by `clawdcursor doctor --setup` in <data dir>/realtime.json:
 * { "agent": "claude" | "codex", "model": "sonnet" }. `--agent` and `--model` override it for one run.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface RealtimeConfig { agent?: 'claude' | 'codex'; model?: string }

/** What Claude Code is offered in the doctor step: the alias `claude --model` takes, and how the Ready line names it. */
export const CLAUDE_MODELS: { alias: string; label: string }[] = [
  { alias: 'sonnet', label: 'Sonnet 5.5' },
  { alias: 'opus', label: 'Opus 5.5' },
  { alias: 'haiku', label: 'Haiku 5.5' },
];

export function realtimeConfigPath(dataDir: string): string { return path.join(dataDir, 'realtime.json'); }

export function readRealtimeConfig(dataDir: string): RealtimeConfig {
  try {
    const c = JSON.parse(fs.readFileSync(realtimeConfigPath(dataDir), 'utf8')) as Record<string, unknown>;
    const out: RealtimeConfig = {};
    if (c.agent === 'claude' || c.agent === 'codex') out.agent = c.agent;
    if (typeof c.model === 'string' && c.model.trim()) out.model = c.model.trim();
    return out;
  } catch { return {}; }
}

/** A model as the person reads it: "Sonnet 5.5" for an alias we know, else the name as given. */
export function modelLabel(model: string): string {
  return CLAUDE_MODELS.find(m => m.alias === model)?.label ?? model;
}
