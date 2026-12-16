/**
 * Stop ends realtime. A stop (the pill's Stop, `clawdcursor stop`, the banner) writes `stopped.json` in the data dir for
 * every clawdcursor process (core/control.ts). Realtime watches for that file while it runs; and when the person starts
 * clawdcursor again, that is them giving control back, so a file left from before is cleared with `clawdcursor resume`.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export const stoppedFile = (dataDir: string): string => path.join(dataDir, 'stopped.json');
export const isStoppedNow = (dataDir: string): boolean => fs.existsSync(stoppedFile(dataDir));

/** Call `onStop` once when the stop file appears. Returns the function that ends the watching. */
export function watchStop(dataDir: string, onStop: () => void, everyMs = 400): () => void {
  const timer = setInterval(() => {
    if (!isStoppedNow(dataDir)) return;
    clearInterval(timer);
    onStop();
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
