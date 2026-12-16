/**
 * The hand-off stamp (core reads it: src/core/handoff.ts): on release of the hotkey, `<dataDir>/run/handoff-<runId>.json`
 * holds `{ runId, at }`, so clawdcursor does not count the release itself as "the user is using the computer". The
 * run id is the CLAWDCURSOR_RUN_ID of the MCP server the agent started.
 */
import * as fs from 'fs';
import * as path from 'path';

const dirOf = (dataDir: string) => path.join(dataDir, 'run');
export const handoffFile = (dataDir: string, runId: string) => path.join(dirOf(dataDir), `handoff-${runId}.json`);

export interface Handoff { stamp(at: number): void; clear(): void }

export function createHandoff(dataDir: string, runId: string): Handoff {
  const file = handoffFile(dataDir, runId);
  return {
    stamp(at) {
      try {
        fs.mkdirSync(dirOf(dataDir), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ runId, at }), { mode: 0o600 });
        fs.renameSync(tmp, file);   // the reader never sees half a file
      } catch { /* without a stamp the normal wait applies: slower, never unsafe */ }
    },
    clear() { fs.rmSync(file, { force: true }); },
  };
}

/** Stamps left by runs that did not exit cleanly: older than a day. */
export function sweepStaleHandoffs(dataDir: string, now = Date.now()): void {
  try {
    for (const f of fs.readdirSync(dirOf(dataDir))) {
      if (!/^handoff-.*\.json(\..*)?$/.test(f)) continue;
      const p = path.join(dirOf(dataDir), f);
      if (now - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { force: true });
    }
  } catch { /* no run folder */ }
}
