/**
 * What a stop does to realtime depends on who made it (the "by" field of `stopped.json`, written for every clawdcursor
 * process by core/control.ts):
 *   - "pill": the pill's Stop button or a double-click on it. Realtime stays: it stops the running request, closes any open
 *     question, clears the stop (the same as `clawdcursor resume`, so the next request is not refused) and goes dormant.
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
 * Call `onStop(by)` once each time the stop file appears (a stop that is cleared and made again calls again). Returns the
 * function that ends the watching.
 */
export function watchStop(dataDir: string, onStop: (by: string) => void, everyMs = 400): () => void {
  let seen = false;
  const timer = setInterval(() => {
    const now = isStoppedNow(dataDir);
    if (!now) { seen = false; return; }
    if (seen) return;
    seen = true;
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
