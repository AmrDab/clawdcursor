/**
 * The bridge's Win32 helpers ($script:CsHelpers in scripts/ps-bridge.ps1) are C# compiled at start by one Add-Type inside
 * a try/catch: a compile error, or a warning (Add-Type fails on those too), leaves the bridge without ScreenPM and the
 * rest, and nothing says so. Here that here-string is compiled the way the bridge compiles it, into a DLL in a temp
 * folder. The types are only built, never called: no window is read, the pointer does not move.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { powershellExe, psOpts } from '../platform/ps-spawn';

describe.runIf(process.platform === 'win32')('the bridge\'s C# helpers compile', () => {
  it('scripts/ps-bridge.ps1: $script:CsHelpers, with the mouse-move struct at its Win32 size', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdcursor-bridge-cs-'));
    try {
      const bridge = join(__dirname, '..', '..', 'scripts', 'ps-bridge.ps1');
      const script = join(dir, 'compile.ps1');
      writeFileSync(script, [
        'param($bridge, $dll)',
        "$ErrorActionPreference = 'Stop'",
        'try {',
        '  $src = (Get-Content -Raw -Encoding UTF8 $bridge) -replace "`r`n", "`n"',
        "  $a = $src.IndexOf('$script:CsHelpers = @\"'); $b = $src.IndexOf(\"`n`\"@\", $a)",
        "  if ($a -lt 0 -or $b -lt 0) { throw 'no $script:CsHelpers here-string' }",
        '  Invoke-Expression $src.Substring($a, $b - $a + 3)',
        '  Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes',
        '  Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition $script:CsHelpers -OutputType Library -OutputAssembly $dll',
        '  $asm = [System.Reflection.Assembly]::LoadFile($dll)',
        "  'INPUT=' + [System.Runtime.InteropServices.Marshal]::SizeOf([Activator]::CreateInstance($asm.GetType('ScreenPM+INPUT')))",
        "  'MoveTo=' + [bool]$asm.GetType('ScreenPM').GetMethod('MoveTo')",
        '} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
      ].join('\n'), 'utf8');
      const r = spawnSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, bridge, join(dir, 'bridge.dll')],
        psOpts({ encoding: 'utf8' as const, timeout: 90_000, windowsHide: true }));
      const output = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error) : ''}`;
      expect(r.status, output).toBe(0);
      expect(output).toContain('MoveTo=True');
      // INPUT is 40 bytes in a 64-bit process and 28 in a 32-bit one; any other size and SendInput sends nothing.
      expect(output).toMatch(/INPUT=(40|28)\b/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});
