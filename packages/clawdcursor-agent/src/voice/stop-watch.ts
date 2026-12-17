/**
 * What a stop does to realtime depends on who made it (the "by" field of `stopped.json`, written for every clawdcursor
 * process by core/control.ts):
 *   - "pill": the pill's Stop button or a double-click on it. Realtime stays: it stops the running request, closes any open
 *     question, goes dormant. The stop stays in force, for other agents too, until the next request, which gives control back first
 *     (the same as `clawdcursor resume`); a resume that fails drops that request and says so.
 *   - anything else ("cli": `clawdcursor stop`; "http": the HTTP stop endpoint; or a file with no readable "by"): realtime ends.
 * Ctrl+C and the terminal closing end it too (run.ts). When the person starts clawdcursor again, that is them giving control
 * back, so a file left from before is cleared with `clawdcursor resume`.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export const stoppedFile = (dataDir: string): string => path.join(dataDir, 'stopped.json');
export const isStoppedNow = (dataDir: string): boolean => fs.existsSync(stoppedFile(dataDir));

/** Who made the stop in force: the "by" of the file, '' when it is unreadable or has none. */
export function stoppedBy(dataDir: string): string {
  try { return String(JSON.parse(fs.readFileSync(stoppedFile(dataDir), 'utf8'))?.by ?? ''); } catch { return ''; }
}

/**
 * Call `onStop(by)` each time a stop appears: the file is new, or a different stop replaced it (`clawdcursor stop` after the pill's). Returns the
 * function that ends the watching.
 */
export function watchStop(dataDir: string, onStop: (by: string) => void, everyMs = 400): () => void {
  let seen = '';   // the stop already reported (its whole text): a new stop over an old one is a new stop
  const timer = setInterval(() => {
    let text = '';
    try { text = fs.readFileSync(stoppedFile(dataDir), 'utf8') || '{}'; } catch { seen = ''; return; }
    if (text === seen) return;
    seen = text;
    onStop(stoppedBy(dataDir));
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** `clawdcursor resume`, run by this clawdcursor's own entry point: what it does for the state files stays core's business. */
export function resumeControl(node: string, coreEntry: string): Promise<boolean> {
  return new Promise(resolve => {
    execFile(node, [coreEntry, 'resume'], { windowsHide: true, timeout: 15_000 }, err => resolve(!err));
  });
}
