/**
 * One realtime at a time: two would fight over the hotkey, the microphone and the pill. `<dataDir>/run/realtime.lock` holds
 * the pid and the process start time of the holder; a lock whose process is gone, or whose pid now belongs to another
 * process (a different start time: the pid was reused), is stale and is taken over.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { CoreContext } from '../task';

export const lockFile = (dataDir: string): string => path.join(dataDir, 'run', 'realtime.lock');

/** Start times are compared with this much slack (the OS reports them to a second or so). */
const SLACK_MS = 5000;

export interface LockEnv {
  pid: number;
  isAlive(pid: number): boolean;
  /** The process start time in ms since the epoch, or null when it cannot be found. */
  startOf(pid: number): number | null;
}

export function realEnv(ctx: CoreContext): LockEnv {
  return {
    pid: process.pid,
    isAlive: pid => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'EPERM'; } },
    startOf: pid => ctx.startTimeOf?.(pid) ?? (pid === process.pid ? Date.now() - process.uptime() * 1000 : null),
  };
}

export type Claim = { ok: true; release(): void } | { ok: false; pid: number };

function holder(file: string, env: LockEnv): number | null {
  let held: { pid?: unknown; startTime?: unknown };
  try { held = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }   // unreadable: stale
  const pid = Number(held.pid);
  if (!Number.isInteger(pid) || pid <= 0 || pid === env.pid) return null;
  if (!env.isAlive(pid)) return null;
  const was = Number(held.startTime), now = env.startOf(pid);
  if (Number.isFinite(was) && now !== null && Math.abs(now - was) > SLACK_MS) return null;   // the pid was reused
  return pid;
}

export function claimLock(dataDir: string, env: LockEnv): Claim {
  const file = lockFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mine = JSON.stringify({ pid: env.pid, startTime: env.startOf(env.pid) ?? Date.now() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, mine, { flag: 'wx' });
      return { ok: true, release: () => { try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === env.pid) fs.rmSync(file, { force: true }); } catch { /* gone */ } } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: true, release: () => undefined };   // cannot write here: not worth refusing to run
      const pid = holder(file, env);
      if (pid !== null) return { ok: false, pid };
      try { fs.rmSync(file, { force: true }); } catch { /* retry decides */ }
    }
  }
  return { ok: false, pid: 0 };
}
