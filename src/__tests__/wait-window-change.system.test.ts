/**
 * The bridge's wait-window-change (a launch waits for its window inside PowerShell instead of polling list-windows from node):
 * answers at once when a window is new to the caller, and otherwise when its time is up. Run for real in PowerShell with a
 * fake window list (Cmd-ListWindows): nothing reaches the desktop.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { runPsJson } from './helpers/ps-bridge-harness';

describe.runIf(process.platform === 'win32')('Cmd-WaitWindowChange', () => {
  let r: Array<{ changed: boolean; n: number; reads: number; ms: number }>;
  beforeAll(() => {
    const setup = `
$script:Reads = 0
$script:Script = @()   # the list each read returns, in order; the last one repeats
function Cmd-ListWindows {
  $i = [Math]::Min($script:Reads, $script:Script.Count - 1); $script:Reads++
  return @{ windows = @($script:Script[$i]); shellProcessId = 4 }
}
function W($h, $t, $min) { @{ handle = [int64]$h; title = $t; isMinimized = [bool]$min } }
function Run($known, $timeoutMs) {
  $script:Reads = 0
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $r = Cmd-WaitWindowChange ([pscustomobject]@{ known = $known; timeoutMs = $timeoutMs })
  ConvertTo-Json -InputObject @{ changed = [bool]$r.changed; n = @($r.windows).Count; reads = $script:Reads; ms = $sw.ElapsedMilliseconds } -Compress
}`;
    r = runPsJson(['Cmd-WaitWindowChange'], setup, [
      // a window the caller has not seen: answered on the first read
      `$script:Script = @(,@((W 1 'Files' 0), (W 2 'Untitled - Paint' 0))); Run @('1|Files|0') 3000`,
      // nothing new: answers when the time is up, with the list as it is
      `$script:Script = @(,@((W 1 'Files' 0))); Run @('1|Files|0') 300`,
      // the new window shows up on the third read
      `$script:Script = @(,@((W 1 'Files' 0))) + @(,@((W 1 'Files' 0))) + @(,@((W 1 'Files' 0), (W 2 'Paint' 0))); Run @('1|Files|0') 3000`,
      // a title that changed, and a window that was minimized and is restored, are changes too
      `$script:Script = @(,@((W 1 'Files - D:' 0))); Run @('1|Files|0') 3000`,
      `$script:Script = @(,@((W 1 'Files' 0))); Run @('1|Files|1') 3000`,
      // one known entry as a bare string (ConvertFrom-Json does that to a one-element array)
      `$script:Script = @(,@((W 1 'Files' 0))); Run '1|Files|0' 200`,
    ]) as typeof r;
  });

  it('answers at once for a window the caller has not seen', () => {
    expect(r[0]).toMatchObject({ changed: true, n: 2, reads: 1 });
    expect(r[0].ms).toBeLessThan(1500);
  });
  it('answers at the deadline, unchanged, when nothing is new', () => {
    expect(r[1]).toMatchObject({ changed: false, n: 1 });
    expect(r[1].ms).toBeGreaterThanOrEqual(250);
    expect(r[1].reads).toBeGreaterThan(1);
  });
  it('keeps reading until the window comes up', () => {
    expect(r[2]).toMatchObject({ changed: true, n: 2, reads: 3 });
  });
  it('a changed title or minimized state counts as a change', () => {
    expect(r[3]).toMatchObject({ changed: true, reads: 1 });
    expect(r[4]).toMatchObject({ changed: true, reads: 1 });
  });
  it('takes a single known entry given as a string', () => {
    expect(r[5]).toMatchObject({ changed: false, n: 1 });
  });
});
