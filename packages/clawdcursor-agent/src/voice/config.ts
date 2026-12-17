/**
 * Which agent and model `clawdcursor realtime` uses, saved by `clawdcursor doctor --setup` in <data dir>/realtime.json:
 * { "agent": "claude" | "codex", "model": "sonnet" }. `--agent` and `--model` override it for one run.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface RealtimeConfig { agent?: 'claude' | 'codex'; model?: string; /** The keys held to talk, e.g. "Ctrl+Win" */ hotkey?: string;
  /** false: the wake word is off (tap or hold only); on when unset. */ wake?: boolean;
  /** The microphone's name; the system default when unset. */ mic?: string;
  /** The speech model the person chose in the menu (models.ts id): never overridden by anything automatic. */ speech?: string;
  /** The one realtime picked itself because this PC was too slow for the default; used when `speech` is not set. */ speechAuto?: string }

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
    if (typeof c.hotkey === 'string' && c.hotkey.trim()) out.hotkey = c.hotkey.trim();
    if (c.wake === false) out.wake = false;
    if (typeof c.mic === 'string' && c.mic.trim()) out.mic = c.mic.trim();
    if (typeof c.speech === 'string' && c.speech.trim()) out.speech = c.speech.trim();
    if (typeof c.speechAuto === 'string' && c.speechAuto.trim()) out.speechAuto = c.speechAuto.trim();
    return out;
  } catch { return {}; }
}

/** Save `next` as the whole file (callers merge what they keep). */
export function writeRealtimeConfig(dataDir: string, next: RealtimeConfig): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(realtimeConfigPath(dataDir), `${JSON.stringify(next, null, 2)}\n`);
}

/** A model as the person reads it: "Sonnet 5.5" for an alias we know, else the name as given. */
export function modelLabel(model: string): string {
  return CLAUDE_MODELS.find(m => m.alias === model)?.label ?? model;
}
