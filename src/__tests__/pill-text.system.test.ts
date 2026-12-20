/**
 * The shipped pills break a thread line exactly as core/pill-text.ts does: the C# of scripts/banner.ps1 (class PillText,
 * loaded with Add-Type as the pill loads it; no window is made) and the Swift of scripts/mac/overlay.swift (its `wraptest`
 * mode, which draws nothing). One set of cases, one fixed measure, three implementations.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { powershellExe, psOpts } from '../platform/ps-spawn';
import { macOverlayBinary } from '../platform/mac-swift-binary';
import { testMeasure, wrapRows } from '../core/pill-text';
import { PILL_CASES } from './helpers/pill-text-cases';

const want = PILL_CASES.map(c => wrapRows(c.t, c.w, c.l, testMeasure));

describe.runIf(process.platform === 'win32')('banner.ps1 PillText.Wrap vs core/pill-text.ts (Windows only)', () => {
  it('gives the same rows for every case', () => {
    const script = path.resolve(__dirname, '../../scripts/banner.ps1');
    const cases = Buffer.from(PILL_CASES.map(c => `${c.w}\t${c.l}\t${c.t}`).join('\n'), 'utf8').toString('base64');
    const ps = `
      $src = [System.IO.File]::ReadAllText('${script.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
      $m = [regex]::Match($src, "(?s)-TypeDefinition @'\\r?\\n(.*?)\\r?\\n'@")
      Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition $m.Groups[1].Value
      $out = [PillText]::TestWrap([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cases}')))
      [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($out))`;
    const out = execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
      psOpts({ encoding: 'utf8' as const, timeout: 90_000, windowsHide: true }));
    const got = Buffer.from(out.trim(), 'base64').toString('utf8').replace(/\n$/, '').split('\n').map(l => l.split('\t'));
    expect(got.length).toBe(want.length);
    PILL_CASES.forEach((c, i) => expect(got[i], c.name).toEqual(want[i]));
  }, 120_000);
});

describe.runIf(process.platform === 'darwin')('overlay.swift wrapRows vs core/pill-text.ts (macOS only)', () => {
  it('gives the same rows for every case', async () => {
    const script = path.resolve(__dirname, '../../scripts/mac/overlay.swift');
    const bin = await macOverlayBinary.compile(script, fs.mkdtempSync(path.join(os.tmpdir(), 'cc-pilltext-')));
    expect(bin, 'swiftc must be able to build scripts/mac/overlay.swift').toBeTruthy();
    const r = spawnSync(bin!, ['wraptest'], { input: JSON.stringify(PILL_CASES.map(c => ({ t: c.t, w: c.w, l: c.l }))), encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(0);
    const got = JSON.parse(r.stdout) as string[][];
    expect(got.length).toBe(want.length);
    PILL_CASES.forEach((c, i) => expect(got[i], c.name).toEqual(want[i]));
  }, 300_000);
});
