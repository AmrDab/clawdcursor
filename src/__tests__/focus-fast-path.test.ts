/**
 * focus-window on a window that is already in front returns at once (no UIA SetFocus, topmost toggle, sleeps or desktop-wide
 * window list: ~2.9 s live for a window that had just opened). The bridge is PowerShell run only in the system tests with fakes,
 * and raising a real window is not something a test may do, so this pins the order of the code: the already-in-front checks come
 * BEFORE the raising steps, and the raising steps are still there for any other window.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const ps = readFileSync(join(__dirname, '..', '..', 'scripts', 'ps-bridge.ps1'), 'utf8');
const body = ps.slice(ps.indexOf('function Cmd-FocusWindow'), ps.indexOf('# ── Command: restore-foreground'));

describe('Cmd-FocusWindow', () => {
  it('returns at once for a handle that is already the foreground window and not minimized, before listing every window', () => {
    const quick = body.indexOf('Get-TopLevelByHandle $byHandle');
    const list = body.indexOf('$root.FindAll([System.Windows.Automation.TreeScope]::Children');
    expect(quick).toBeGreaterThan(0);
    expect(body.indexOf('return Get-FocusedReply $quick', quick)).toBeLessThan(list);
    expect(body).toMatch(/GetForegroundWindow\(\) -eq \$qh -and -not \[ScreenPM\]::IsIconic\(\$qh\)/);
  });

  it('a title / pid match that is already in front also returns before any raising step', () => {
    const early = body.indexOf('return Get-FocusedReply $target $hwnd');
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(body.indexOf('$target.SetFocus()'));
    expect(early).toBeLessThan(body.indexOf('SetForegroundWindow($hwnd)'));
  });

  it('any other window still goes the whole way: raise, verify by reading the foreground back, Alt-tap fallback', () => {
    expect(body).toContain('$target.SetFocus()');
    expect(body).toContain('SetForegroundWindow($hwnd)');
    expect(body).toContain('$foreground = ([Win32UIA]::GetForegroundWindow() -eq $hwnd)');
    expect(body).toContain("SendWait('%')");
  });
});
