/** Runs one instant command (instant.ts) on clawdcursor's tools. It never throws; a refusal is a result. */
import type { InstantCommand } from './instant';

/** One clawdcursor server, the same one the agent uses. */
export interface ToolCaller {
  call(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }>;
}

export async function runInstant(cmd: InstantCommand, caller: ToolCaller): Promise<{ ok: boolean; text: string; /** clawdcursor's own words on success */ raw?: string }> {
  try {
    const r = await caller.call(cmd.call.tool, cmd.call.args);
    return r.ok ? { ok: true, text: cmd.done, raw: r.text } : { ok: false, text: r.text.trim() || 'clawdcursor refused the action' };
  } catch (e) {
    return { ok: false, text: (e as Error).message };
  }
}
