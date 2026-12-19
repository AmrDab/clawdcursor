import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { claimLock, lockFile, type LockEnv } from '../src/voice/lock';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-lock-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const env = (pid: number, starts: Record<number, number | null>, alive: number[]): LockEnv => ({ pid, isAlive: p => alive.includes(p), startOf: p => starts[p] ?? null });

describe('one realtime at a time', () => {
  it('the first takes the lock; a second is told who has it; releasing frees it', () => {
    const a = claimLock(dir, env(100, { 100: 1_000_000 }, [100]));
    expect(a.ok).toBe(true);
    const b = claimLock(dir, env(200, { 200: 2_000_000, 100: 1_000_000 }, [100, 200]));
    expect(b).toEqual({ ok: false, pid: 100 });
    if (a.ok) a.release();
    expect(fs.existsSync(lockFile(dir))).toBe(false);
    expect(claimLock(dir, env(200, { 200: 2_000_000 }, [200])).ok).toBe(true);
  });
  it('a lock whose process is gone is taken over', () => {
    claimLock(dir, env(100, { 100: 1_000_000 }, [100]));
    const b = claimLock(dir, env(200, { 200: 2_000_000 }, [200]));       // 100 is not alive
    expect(b.ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(lockFile(dir), 'utf8')).pid).toBe(200);
  });
  it('a reused pid (alive, but started later than the lock says) does not count', () => {
    claimLock(dir, env(100, { 100: 1_000_000 }, [100]));
    const b = claimLock(dir, env(200, { 200: 9_000_000, 100: 8_000_000 }, [100, 200]));   // pid 100 is some other process now
    expect(b.ok).toBe(true);
  });
  it('an unreadable lock is stale', () => {
    fs.mkdirSync(path.dirname(lockFile(dir)), { recursive: true });
    fs.writeFileSync(lockFile(dir), 'garbage');
    expect(claimLock(dir, env(200, {}, [200])).ok).toBe(true);
  });
  it('release only removes its own lock', () => {
    const a = claimLock(dir, env(100, { 100: 1 }, [100]));
    fs.writeFileSync(lockFile(dir), JSON.stringify({ pid: 300, startTime: 5 }));
    if (a.ok) a.release();
    expect(fs.existsSync(lockFile(dir))).toBe(true);
  });
});
