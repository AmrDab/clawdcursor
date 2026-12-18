/**
 * Hand-off from `clawdcursor realtime`: the person's own hotkey input is not "the user is using the computer".
 *
 * On release of the push-to-talk key the realtime session writes `<dataDir>/run/handoff-<runId>.json` with
 * `{ runId, at: <release epoch ms> }`. The MCP server that agent started has the same CLAWDCURSOR_RUN_ID, and reads it:
 * user input at or before `at` + 300 ms (the key release itself) does not count as activity. Input after that counts
 * exactly as before. The stamp only excuses input up to that moment; it never turns the guard off, and a process with no run
 * id, another run id or no stamp is not affected.
 */
import * as fs from 'fs';
import * as path from 'path';
import { DATA_DIR } from '../paths';

/** How long after the release the key-up event can still arrive. */
export const HANDOFF_SLACK_MS = 300;

export function handoffFile(runId: string, dataDir: string = DATA_DIR): string {
  return path.join(dataDir, 'run', `handoff-${runId}.json`);
}

let dir = DATA_DIR;
export function __setHandoffDirForTests(d: string | null): void { dir = d ?? DATA_DIR; cache = null; }

/** A release cannot be in the future: a stamp beyond now + the slack (a wrong clock, a bad file) would excuse all input until then. */
const sane = (at: number): number => at > Date.now() + HANDOFF_SLACK_MS ? 0 : at;

let cache: { file: string; mtimeMs: number; at: number } | null = null;

/** The release time (epoch ms) this process's run was handed, or 0 when there is no stamp (or one dated in the future). Re-read only when the file changes. */
export function handoffAt(env: NodeJS.ProcessEnv = process.env): number {
  const id = env.CLAWDCURSOR_RUN_ID;
  if (!id || !/^[\w.-]{1,64}$/.test(id)) return 0;
  const file = handoffFile(id, dir);
  try {
    const st = fs.statSync(file);
    if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs) return sane(cache.at);
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { runId?: unknown; at?: unknown };
    const at = j.runId === id && typeof j.at === 'number' && Number.isFinite(j.at) ? j.at : 0;
    cache = { file, mtimeMs: st.mtimeMs, at };
    return sane(at);
  } catch { return 0; }
}
