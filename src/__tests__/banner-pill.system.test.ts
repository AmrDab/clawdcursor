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
    ...psOpts({ stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...overlayEnv(mode), CLAWD_PAUSE_SOUND: '0', CLAWD_BANNER_TEST: '1', LOCALAPPDATA: process.env.LOCALAPPDATA } }),
  });
  let err = '';
  child.stderr!.on('data', d => { err += d; });
  let out = '';
  child.stdout!.on('data', d => { out += d; });
  let exited: number | null | undefined;
  const done = new Promise<number | null>(res => child.on('exit', c => { exited = c; res(c); }));
  await wait(3500);   // the script compiles its C# first
  for (const l of lines) { child.stdin!.write(`${l}\n`); await wait(100); }
  if (whileUp) await whileUp(child.pid!, l => { child.stdin!.write(`${l}\n`); }); else await wait(holdMs);
  const diedEarly = exited;
  child.stdin!.end();
  const code = await done;
  return { err: err.trim(), out, diedEarly, code };
}

/** Seconds of CPU the process has used so far. */
const cpuSeconds = (pid: number) => Number(execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.TotalSeconds`],
  psOpts({ encoding: 'utf8' as const, windowsHide: true })).trim());

/** The visible windows of a process: [{ w, h, affinity }] in this (DPI-unaware) process's coordinates, so DIP at the display's scale. */
const windowsOf = (pid: number): { w: number; h: number; affinity: number }[] => {
  const ps = `
    Add-Type -TypeDefinition @'
    using System; using System.Collections.Generic; using System.Runtime.InteropServices;
    public class WinProbe {
      [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
      delegate bool EnumProc(IntPtr h, IntPtr d);
      [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr d);
      [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
      [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
      [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
      [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
      public static string Dump(uint pid) {
        var l = new List<string>();
        EnumWindows((h, d) => { uint p; GetWindowThreadProcessId(h, out p); if (p != pid || !IsWindowVisible(h)) return true;
          RECT r; GetWindowRect(h, out r); uint a; GetWindowDisplayAffinity(h, out a);
          l.Add(("{'w':" + (r.R - r.L) + ",'h':" + (r.B - r.T) + ",'affinity':" + a + "}").Replace((char)39, (char)34)); return true; }, IntPtr.Zero);
        return "[" + string.Join(",", l.ToArray()) + "]";
      }
    }
'@
    [WinProbe]::Dump(${pid})`;
  return JSON.parse(execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
    psOpts({ encoding: 'utf8' as const, windowsHide: true })).trim());
};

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

  it('the right-click menu: a MENU line, opened, is a capture-excluded window of the expected size; a choice is written as CHOOSE <id>', async () => {
    const menu = { title: 'clawdcursor realtime', state: 'Ready', kind: 'ok', items: [
      { id: 'model:claude:opus', label: 'Opus', checked: true, hint: 'fastest' }, { id: 'model:claude:sonnet', label: 'Sonnet' }, { line: true },
      { id: 'model', label: 'Model and agent', children: [{ id: 'model:codex:default', label: 'Codex' }] }, { id: 'bad id!', label: 'Dropped' },
    ] };
    let seen: { w: number; h: number; affinity: number }[] = [];
    // The menu is realtime's: a MIC line first (an ordinary pill has no menu, below).
    const r = await runPill({ activity: 'Working' }, ['MIC idle', `MENU ${JSON.stringify(menu)}`, 'MENUOPEN'], 0, async (_pid, send) => {
      await wait(1000);
      seen = windowsOf(_pid);
      send('MENUPICK model:claude:sonnet'); send('MENUPICK model'); send('MENUPICK nope');   // a choice; a parent and an unknown id are not choices
      await wait(800);
    });
    // 260 DIP wide plus 12 DIP of shadow each side; 6 + 46 + 13 + (32 + 32 + 13 + 32) + 6 = 180 DIP tall plus the shadow: the pill's bar is 44 DIP high.
    const m = seen.filter(w => Math.abs(w.w - 284) <= 3 && Math.abs(w.h - 204) <= 3);
    expect(m.length, `menu window not found among ${JSON.stringify(seen)}`).toBe(1);
    expect(m[0].affinity).toBe(0x11);   // WDA_EXCLUDEFROMCAPTURE
    expect(r.out.split(/\r?\n/).filter(l => l.startsWith('CHOOSE '))).toEqual(['CHOOSE model:claude:sonnet']);
    expect(r.diedEarly, `pill died early: ${r.err}`).toBeUndefined();
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
  }, 40_000);

  it('an ordinary pill (no MIC line) opens no menu: it would take the foreground from the app being worked in', async () => {
    const menu = { title: 'clawdcursor realtime', state: 'Ready', kind: 'ok', items: [{ id: 'model:claude:opus', label: 'Opus' }] };
    let seen: { w: number; h: number; affinity: number }[] = [];
    const r = await runPill({ activity: 'Working' }, [`MENU ${JSON.stringify(menu)}`, 'MENUOPEN'], 0, async pid => {
      await wait(1000);
      seen = windowsOf(pid);
    });
    expect(seen.filter(w => Math.abs(w.w - 284) <= 3), `a menu-wide window among ${JSON.stringify(seen)}`).toEqual([]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
  }, 40_000);

  it('the pill of a realtime run says Realtime, before and after its first MIC line; any other pill says ClawdCursor', async () => {
    const saved = { id: process.env.CLAWDCURSOR_RUN_ID, tok: process.env.CLAWDCURSOR_RT_TOKEN };
    process.env.CLAWDCURSOR_RUN_ID = 'voice-1'; process.env.CLAWDCURSOR_RT_TOKEN = 'a'.repeat(64);   // as realtime starts its server (run.ts realtimeEntry)
    let r: Awaited<ReturnType<typeof runPill>>;
    try { r = await runPill({ activity: 'Working' }, ['TESTPROBE', 'MIC listening', 'TESTPROBE'], 500); }
    finally {
      for (const [k, v] of [['CLAWDCURSOR_RUN_ID', saved.id], ['CLAWDCURSOR_RT_TOKEN', saved.tok]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    expect(r.out.split(/\r?\n/).filter(l => l.startsWith('PROBE ')).map(l => l.split(' ').at(-1))).toEqual(['brand=Realtime', 'brand=Realtime']);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
  }, 40_000);

  it('the play button: visible while dormant, a click writes LISTEN, hidden while working', async () => {
    const r = await runPill({ activity: 'Working' }, ['MIC dormant', 'TESTPROBE', 'TESTLISTEN', 'MIC working', 'TESTPROBE'], 1000);
    expect(r.out.split(/\r?\n/).filter(l => l.startsWith('PROBE ') || l === 'LISTEN')).toEqual(
      ['PROBE listen=True hold=False brand=ClawdCursor', 'LISTEN', 'PROBE listen=False hold=True brand=ClawdCursor']);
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
    it(`uses little CPU while it ${label} (under ${limit} % of one core)`, async () => {
      // The lowest of up to three readings. A busy machine only ever adds CPU time, so one clean reading shows what the
      // pill costs, and a pill that really got slower is over the limit in all three.
      let pct = Infinity;
      const r = await runPill({ activity: 'Working' }, [first, 'LEVEL 0.4'], 0, async (pid, send) => {
        await wait(5000);   // let the compile and the first frames settle (the system tests may run side by side)
        for (let n = 0; n < 3 && !(pct < limit); n++) {
          const a = cpuSeconds(pid), t0 = Date.now();
          for (let i = 0; i < 20; i++) { await wait(500); send(`LEVEL ${((i % 5) / 5).toFixed(2)}`); }   // LEVEL twice a second here (the daemon sends about ten), 10 s in all
          const b = cpuSeconds(pid), secs = (Date.now() - t0) / 1000, now = (b - a) / secs * 100;
          pct = Math.min(pct, now);
          console.log(`pill CPU, ${first}: ${now.toFixed(2)} % of one core over ${secs.toFixed(1)} s`);
        }
      });
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(pct).toBeGreaterThanOrEqual(0);
      expect(pct).toBeLessThan(limit);
    }, 80_000);
  }
});

