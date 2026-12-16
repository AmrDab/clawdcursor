/**
 * The Windows pill, started for real (it shows for about two seconds): the script must load and survive what clawdcursor
 * realtime sends it. A variable clash once made it die at startup, silently (banner.ts ignores stderr).
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'child_process';
import path from 'path';
import { psArgs, overlayEnv, pillArgs } from '../core/banner';
import { powershellExe } from '../platform/ps-spawn';

describe.runIf(process.platform === 'win32')('banner.ps1 (Windows only)', () => {
  it('starts, takes MIC / LEVEL / LINES / ACTIVITY lines without an error, and exits 0 when stdin closes', async () => {
    const script = path.resolve(__dirname, '../../scripts/banner.ps1');
    const mode = { activity: 'Working' };
    const child = spawn(powershellExe(), psArgs(script, pillArgs(mode)), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: overlayEnv(mode) });
    let err = '';
    child.stderr!.on('data', d => { err += d; });
    child.stdout!.resume();
    let exited: number | null | undefined;
    const done = new Promise<number | null>(res => child.on('exit', c => { exited = c; res(c); }));
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    await wait(1500);   // the script compiles its C# first
    for (const l of [
      'MIC listening', 'LEVEL 0.5', `LINES ${JSON.stringify([{ t: 'You: open paint', d: true }, { t: 'On it.', d: false }])}`,
      'MIC dormant', 'MIC working', 'ACTIVITY Typing in Paint', 'MIC idle',
    ]) { child.stdin!.write(`${l}\n`); await wait(100); }
    await wait(2000);
    expect(exited, `pill died early: ${err}`).toBeUndefined();
    expect(err.trim()).toBe('');
    child.stdin!.end();
    expect(await done).toBe(0);
  }, 30_000);
});
