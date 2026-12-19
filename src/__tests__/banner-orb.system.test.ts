/**
 * The pill's orb engine (class OrbEngine in scripts/banner.ps1, a port of Thinking Orbs, MIT) against the library's own
 * golden data: the dots of a few frames of each state the pill shows (dark theme, the 20 px preset), as numbers.
 * The C# is loaded the way the pill loads it (PowerShell Add-Type), so this runs the shipped code.
 * The fixture is an extract of the library's spec/orbs-golden.json (see its "source").
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import path from 'path';
import { powershellExe, psOpts } from '../platform/ps-spawn';

interface Fixture { tolerance: number; size: number; cases: Record<string, number[]> }

describe.runIf(process.platform === 'win32')('the pill orb engine vs the library golden data (Windows only)', () => {
  const fixture: Fixture = JSON.parse(readFileSync(path.resolve(__dirname, 'fixtures', 'orb-golden-20.json'), 'utf8'));
  const script = path.resolve(__dirname, '../../scripts/banner.ps1');

  const run = () => {
    const keys = Object.keys(fixture.cases).map(k => k.split('@'));
    const ps = `
      $src = [System.IO.File]::ReadAllText('${script.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
      $m = [regex]::Match($src, "(?s)-TypeDefinition @'\\r?\\n(.*?)\\r?\\n'@")
      Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition $m.Groups[1].Value
      $o = [ordered]@{}
      foreach ($k in @(${keys.map(([s, t]) => `@('${s}', ${t})`).join(', ')})) { $o[$k[0] + '@' + $k[1]] = [OrbEngine]::Frame($k[0], ${fixture.size}, [double]$k[1]) }
      $o | ConvertTo-Json -Compress -Depth 3`;
    const out = execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
      psOpts({ encoding: 'utf8' as const, timeout: 90_000, windowsHide: true }));
    return JSON.parse(out) as Record<string, number[]>;
  };

  it('computes the same dots as the library for working, searching, listening and breathing', () => {
    const got = run();
    for (const [key, want] of Object.entries(fixture.cases)) {
      const have = got[key];
      expect(have, key).toBeDefined();
      expect(have.length, `${key}: dot count`).toBe(want.length);
      const dots = (a: number[]) => Array.from({ length: a.length / 6 }, (_, i) => a.slice(6 * i, 6 * i + 6));
      // The draw order is far to near. Dots at the same depth may come in either order, and a port is not asked to match
      // that (the library's own Swift port found the same), so each golden dot is matched to the nearest unused dot of ours.
      const zs = dots(have).map(d => d[2]);
      expect(zs, `${key}: far to near`).toEqual([...zs].sort((x, y) => x - y));
      const mine = dots(have);
      dots(want).forEach((w, i) => {
        let best = -1, bestD = Infinity;
        mine.forEach((m, j) => { const d = Math.abs(m[0] - w[0]) + Math.abs(m[1] - w[1]) + Math.abs(m[2] - w[2]); if (d < bestD) { bestD = d; best = j; } });
        const m = mine.splice(best, 1)[0];
        for (let c = 0; c < 6; c++) {
          expect(Math.abs(m[c] - w[c]), `${key} dot ${i} field ${'xyzrwa'[c]}: ${m[c]} vs ${w[c]}`).toBeLessThanOrEqual(fixture.tolerance);
        }
      });
    }
  }, 120_000);
});
