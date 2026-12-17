/**
 * The Windows pill, started for real (it shows for about two seconds per scenario): the script must load and survive what
 * clawdcursor realtime sends it, what the normal agent pill gets, and what the pause card gets. A variable clash once made it
 * die at startup, silently (banner.ts ignores stderr). Each scenario: alive after the commands, stderr empty, exit 0 when
 * stdin closes. Also the pill's CPU while it listens and animates (the orb runs at about 30 fps).
 */
import { describe, it, expect } from 'vitest';
import { spawn, execFileSync } from 'child_process';
import path from 'path';
import { psArgs, overlayEnv, pillArgs, type OverlayMode } from '../core/banner';
import { powershellExe, psOpts } from '../platform/ps-spawn';

const script = path.resolve(__dirname, '../../scripts/banner.ps1');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Start the pill, send each line (100 ms apart) after the script has compiled, stay up `holdMs`, close stdin. */
async function runPill(mode: OverlayMode, lines: string[], holdMs = 2000, whileUp?: (pid: number, send: (line: string) => void) => Promise<void>) {
  const child = spawn(powershellExe(), psArgs(script, pillArgs(mode)), {
    // cwd: a private run dir, and the parent's LOCALAPPDATA kept in the env (PowerShell writes its module cache there; with
    // it missing it wrote Microsoft/Windows/PowerShell/ModuleAnalysisCache into the cwd).
    ...psOpts({ stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...overlayEnv(mode), CLAWD_PAUSE_SOUND: '0', LOCALAPPDATA: process.env.LOCALAPPDATA } }),
  });
  let err = '';
  child.stderr!.on('data', d => { err += d; });
  child.stdout!.resume();
  let exited: number | null | undefined;
  const done = new Promise<number | null>(res => child.on('exit', c => { exited = c; res(c); }));
  await wait(3500);   // the script compiles its C# first
  for (const l of lines) { child.stdin!.write(`${l}\n`); await wait(100); }
  if (whileUp) await whileUp(child.pid!, l => { child.stdin!.write(`${l}\n`); }); else await wait(holdMs);
  const diedEarly = exited;
  child.stdin!.end();
  const code = await done;
  return { err: err.trim(), diedEarly, code };
}

/** Seconds of CPU the process has used so far. */
const cpuSeconds = (pid: number) => Number(execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.TotalSeconds`],
  psOpts({ encoding: 'utf8' as const, windowsHide: true })).trim());

describe.runIf(process.platform === 'win32')('banner.ps1 (Windows only)', () => {
  it('realtime: takes MIC / LEVEL / LINES / ACTIVITY lines without an error, and exits 0 when stdin closes', async () => {
    const r = await runPill({ activity: 'Working' }, [
      'MIC listening', 'LEVEL 0.5', `LINES ${JSON.stringify([{ t: 'You: open paint', d: true }, { t: 'On it.', d: false }])}`,
      'MIC transcribing', 'MIC dormant', 'MIC working', 'ACTIVITY Typing in Paint', 'HELD ON', 'HELD OFF', 'MIC idle',
    ]);
    expect(r.diedEarly, `pill died early: ${r.err}`).toBeUndefined();
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
  }, 40_000);

  it('the normal agent pill (no MIC line): ACTIVITY, ORB working / paused, HELD, HIDE', async () => {
    const r = await runPill({ activity: 'Clicking in Edge' }, [
      'ORB working', 'ACTIVITY Typing in Paint', 'ACTIVITY ' + 'a very long text that runs through the window like a sign '.repeat(2),
      'HELD ON', 'ORB paused', 'HELD OFF', 'ORB working', 'HIDE 300',
    ]);
    expect(r.diedEarly, `pill died early: ${r.err}`).toBeUndefined();
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
  }, 40_000);

  it('the pause card, plain, with choices and with a reply box', async () => {
    const modes: OverlayMode[] = [
      { app: 'Edge', paused: { id: 1, since: 0, message: 'Sign in, then press Resume.' } },
      { paused: { id: 2, since: 0, message: 'Which one?', choices: ['Work account', 'Personal account'] } },
      { paused: { id: 3, since: 0, message: 'Enter the code.', input: { placeholder: 'The 6-digit code', multiline: true } } },
    ];
    for (const mode of modes) {
      const r = await runPill(mode, ['ORB listening']);
      expect(r.diedEarly, `card died early: ${r.err}`).toBeUndefined();
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
    }
  }, 60_000);

  for (const [label, first, limit] of [['listens and animates the orb', 'MIC listening', 3], ['is dormant (the orb breathes at about 4 fps)', 'MIC dormant', 1.5]] as const) {
    it(`uses little CPU while it ${label} (target under 2 % of one core)`, async () => {
      let pct = -1;
      const r = await runPill({ activity: 'Working' }, [first, 'LEVEL 0.4'], 0, async (pid, send) => {
        await wait(5000);   // let the compile and the first frames settle (the system tests may run side by side)
        const a = cpuSeconds(pid), t0 = Date.now();
        for (let i = 0; i < 20; i++) { await wait(500); send(`LEVEL ${((i % 5) / 5).toFixed(2)}`); }   // LEVEL twice a second here (the daemon sends about ten), 10 s in all
        const b = cpuSeconds(pid);
        pct = (b - a) / ((Date.now() - t0) / 1000) * 100;
        console.log(`pill CPU, ${first}: ${pct.toFixed(2)} % of one core over ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      });
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(pct).toBeGreaterThanOrEqual(0);
      expect(pct).toBeLessThan(limit);   // the target is 2 %; the margin is for a busy machine
    }, 80_000);
  }
});

