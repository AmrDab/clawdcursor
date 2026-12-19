/**
 * CLAWD_AGENT_TRACE=1: each agent run is appended to <dataDir>/logs/realtime-agent-YYYYMMDD.jsonl, for a bug report: the request text
 * sent to the agent, the agent's raw event lines (Claude stream-json, Codex --json) and how the run ended, with its duration.
 * Local only. Off: nothing is written and nothing is created. These lines can contain text the agent read from the screen.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface AgentTrace {
  request(text: string): void;
  line(raw: string): void;
  end(ok: boolean, text: string): void;
}

export function agentTrace(dataDir: string, env: NodeJS.ProcessEnv, agent: string, now: () => number = Date.now): AgentTrace | undefined {
  if (env.CLAWD_AGENT_TRACE !== '1') return undefined;
  let started = now();
  const write = (rec: Record<string, unknown>): void => {
    try {
      const d = new Date(now());
      const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      const file = path.join(dataDir, 'logs', `realtime-agent-${day}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify({ t: d.toISOString(), agent, ...rec })}\n`);
    } catch { /* a trace must never matter */ }
  };
  return {
    request: text => { started = now(); write({ kind: 'request', text }); },
    line: raw => { if (raw.trim()) write({ kind: 'event', line: raw }); },
    end: (ok, text) => write({ kind: 'end', ok, ms: now() - started, text }),
  };
}
