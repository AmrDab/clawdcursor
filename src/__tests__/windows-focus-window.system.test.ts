/**
 * ps-bridge focus-window, run for real against fake windows (a fake desktop root, owned dialogs) and the recording
 * Win32UIA / FakeSendKeys of the harness: no window is moved or raised.
 *  - A maximized window stays maximized: SW_SHOWMAXIMIZED (3), never SW_RESTORE (9), which shrank full-screen windows
 *    on every focus (user report 2026-10-16).
 *  - A window handle (the test fence pins a window this way) matches that window and no other: no title search, no
 *    fallback to the process (a Store app's host process owns the windows of every Store app).
 *  - Owned dialogs (Save As) are matched too, after the desktop children, and the reply says the window is owned.
 *  - Titles are compared through ConvertTo-TitleKey on both sides: the live Edge title has a zero-width space inside
 *    "Microsoft Edge" and the title as typed must still match (live eval 2026-11-10).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { FAKE_UIA, runPsJson } from './helpers/ps-bridge-harness';

type Run = { reply: { success: boolean; foreground?: boolean; handle?: number; owned?: boolean; error?: string }; calls: string[]; sent: string[] };

const SETUP = `${FAKE_UIA}
[Win32UIA]::Follows = $true   # SetForegroundWindow brings the window to the front, as it does when it works
$script:owned = @()
function Get-OwnedWindowElements { param($skip) return ,@($script:owned) }
function Win($name, $hwnd, $wpid) { New-FakeEl -Name $name -Type Window -Hwnd $hwnd -ProcessId $wpid }
function Focus([object[]]$wins, [object[]]$owned, [hashtable]$cmd) {
  $script:FakeRoot = New-FakeEl -Name 'Desktop' -Type Pane -Children $wins
  $script:owned = @($owned)
  $r = Cmd-FocusWindow ([pscustomobject]$cmd)
  '{"reply":' + (ConvertTo-Json -InputObject $r -Compress -Depth 5) + ',"calls":' + (ConvertTo-Json -InputObject @([Win32UIA]::Calls) -Compress) +
    ',"sent":' + (ConvertTo-Json -InputObject @([FakeSendKeys]::Sent) -Compress) + '}'
}
$notepad = Win 'Untitled - Notepad' 100 7
# The Win32 z-order's window of a pid UIA's desktop children do not list (pid 9: an always-on-top tool window).
$script:unlisted = Win 'ClippyAI' 500 9
function Get-PidWindowElement { param($wpid) if ($wpid -eq 9) { return $script:unlisted } return $null }
# The window in front that UIA lists as no Window: the tray overflow, a Pane of explorer (pid 7 here, as Notepad).
$script:frontPane = $null
$flyout = New-FakeEl -Name 'System tray overflow window.' -Type Pane -Hwnd 600 -ProcessId 7
function Get-ForegroundUnlisted { param($skip) if ($null -ne $script:frontPane -and -not $skip.ContainsKey([int64]$script:frontPane.Current.NativeWindowHandle)) { return $script:frontPane } }
$edgeTitle = "CC Test Page - [InPrivate] - Microsoft$([char]0x200b) Edge"
`;

describe.runIf(process.platform === 'win32')('ps-bridge focus-window (run for real, fake windows)', () => {
  const CASES = {
    maximized: `[Win32UIA]::Zoomed.Add(100); [Win32UIA]::Foreground = 1\nFocus @($notepad) @() @{ processId = 7 }`,
    normal: `[Win32UIA]::Foreground = 1\nFocus @($notepad) @() @{ processId = 7 }`,
    staysBehind: `[Win32UIA]::Stuck = $true; [Win32UIA]::Foreground = 999\nFocus @($notepad) @() @{ processId = 7 }`,
    handle: `[Win32UIA]::Foreground = 1\nFocus @((Win 'Calculator' 100 300), (Win 'Calculator' 7003 300)) @() @{ handle = 7003; title = 'Calculator'; processId = 300 }`,
    handleGone: `Focus @((Win 'Calculator' 100 300), (Win 'Calculator' 7003 300)) @() @{ handle = 999; title = 'Calculator'; processId = 300 }`,
    ownedByTitle: `[ScreenPM]::Owners[200] = 100; [Win32UIA]::Foreground = 1\nFocus @($notepad) @((Win 'Save As' 200 7)) @{ title = 'save as' }`,
    pidOnly: `[ScreenPM]::Owners[200] = 100; [Win32UIA]::Foreground = 1\nFocus @($notepad) @((Win 'Save As' 200 7)) @{ processId = 7 }`,
    typedTitle: `[Win32UIA]::Foreground = 1\nFocus @((Win 'Other' 100 1), (Win $edgeTitle 200 2)) @() @{ title = 'CC Test Page - [InPrivate] - Microsoft Edge' }`,
    pidTitleNoMatch: `[Win32UIA]::Foreground = 100\nFocus @($notepad) @() @{ processId = 7; title = 'Restore pages?' }`,
    typedTitleAndPid: `[Win32UIA]::Foreground = 1\nFocus @((Win 'Other' 100 2), (Win 'Notes' 200 2), (Win $edgeTitle 300 2)) @() @{ processId = 2; title = 'microsoft  EDGE' }`,
    pidUnlisted: `[Win32UIA]::Foreground = 1\nFocus @($notepad) @() @{ processId = 9 }`,
    pidUnlistedWithTitle: `[Win32UIA]::Foreground = 500\nFocus @($notepad) @() @{ processId = 9; title = 'ClippyAI' }`,
    flyoutByTitle: `$script:frontPane = $flyout; [Win32UIA]::Foreground = 600\nFocus @($notepad) @() @{ title = 'System tray overflow' }`,
    flyoutByPid: `$script:frontPane = $flyout; [Win32UIA]::Foreground = 600\nFocus @($notepad) @() @{ processId = 7 }`,
    flyoutByHandle: `$script:frontPane = $flyout; [Win32UIA]::Foreground = 600\nFocus @($notepad) @() @{ handle = 600 }`,
    alreadyFrontByHandle: `$script:frontPane = $null; [Win32UIA]::Foreground = 7003\nFocus @((Win 'Calculator' 100 300), (Win 'Calculator' 7003 300)) @() @{ handle = 7003 }`,
    alreadyFrontByPid: `$script:frontPane = $null; [Win32UIA]::Foreground = 100\nFocus @($notepad) @() @{ processId = 7 }`,
    minimizedFront: `$script:frontPane = $null; [ScreenPM]::Iconic.Add(100); [Win32UIA]::Foreground = 100\nFocus @($notepad) @() @{ handle = 100 }`,
    flyoutClosed: `$script:frontPane = $null; [Win32UIA]::Foreground = 100\nFocus @($notepad) @() @{ title = 'System tray overflow' }`,
  };
  const keys = Object.keys(CASES) as Array<keyof typeof CASES>;
  let r: Record<keyof typeof CASES, Run>;
  beforeAll(() => {
    const out = runPsJson(['Cmd-FocusWindow', 'ConvertTo-TitleKey', 'Get-TopLevelByHandle', 'Get-FocusedReply'], SETUP, keys.map(k => CASES[k])) as Run[];
    r = Object.fromEntries(keys.map((k, i) => [k, out[i]])) as typeof r;
  }, 120_000);

  it('a maximized window is shown with SW_SHOWMAXIMIZED (3), never SW_RESTORE; any other with SW_RESTORE (9)', () => {
    expect(r.maximized.calls.filter(c => c.startsWith('ShowWindow'))).toEqual(['ShowWindow 100 3']);
    expect(r.normal.calls.filter(c => c.startsWith('ShowWindow'))).toEqual(['ShowWindow 100 9']);
    expect(r.normal.reply).toMatchObject({ success: true, foreground: true, handle: 100 });
    expect(r.normal.sent).toEqual([]);
  });

  it('a window that stays behind gets the Alt tap, and the reply says it is not in front', () => {
    expect(r.staysBehind.sent).toEqual(['%']);
    expect(r.staysBehind.reply).toMatchObject({ success: false, foreground: false });
  });

  it('a handle matches the window with that handle, though another has the same title and process', () => {
    expect(r.handle.reply).toMatchObject({ success: true, handle: 7003 });
    expect(r.handle.calls).toContain('SetForegroundWindow 7003');
    expect(r.handle.calls.join()).not.toMatch(/ 100\b/);
  });

  it('a handle that is not there is "not found": no title or process fallback, nothing raised', () => {
    expect(r.handleGone.reply).toEqual({ success: false, error: 'Window not found: handle=999' });
    expect(r.handleGone.calls).toEqual([]);
  });

  it('an owned dialog is matched by its title and reported owned; a pid alone still takes the main window', () => {
    expect(r.ownedByTitle.reply).toMatchObject({ success: true, handle: 200, owned: true });
    expect(r.pidOnly.reply).toMatchObject({ success: true, handle: 100, owned: false });
  });

  it('the title as typed matches a title with a zero-width space, alone or with the pid', () => {
    expect(r.typedTitle.reply).toMatchObject({ success: true, handle: 200 });
    expect(r.typedTitleAndPid.reply).toMatchObject({ success: true, handle: 300 });
  });

  // Audit 2026-11-19 (20): a pid with a title that matched nothing fell back to the pid's first window and said it matched.
  it('a pid with a title that matches none of its windows is "not found", not the process\'s first window', () => {
    expect(r.pidTitleNoMatch.reply).toMatchObject({ success: false });
    expect(r.pidTitleNoMatch.reply.error).toContain('Window not found');
    expect(r.pidTitleNoMatch.calls).toEqual([]);
  });

  // Live 2026-11-19: ClippyAI's always-on-top window was not among UIA's desktop Window children, so focus by its pid said
  // "Window not found" and an agent refused for "foreground changed" could not focus its way back.
  it('by pid alone, a window UIA does not list is taken from the Win32 z-order and focused', () => {
    expect(r.pidUnlisted.reply).toMatchObject({ success: true, foreground: true, handle: 500 });
    expect(r.pidUnlisted.calls).toContain('SetForegroundWindow 500');
  });

  it('a pid with a title still matches by title only: no z-order fallback, nothing raised', () => {
    expect(r.pidUnlistedWithTitle.reply).toMatchObject({ success: false });
    expect(r.pidUnlistedWithTitle.calls).toEqual([]);
  });

  // Live 2026-12-06: with the tray overflow in front, its title and handle were "Window not found", and its process
  // raised a File Explorer window, which closed it.
  it('a shell flyout in front is found by its title, its handle and its process, and nothing is raised: it is in front', () => {
    for (const run of [r.flyoutByTitle, r.flyoutByPid, r.flyoutByHandle]) {
      expect(run.reply).toMatchObject({ success: true, foreground: true, handle: 600, owned: false });
      expect(run.calls).toEqual([]);
      expect(run.sent).toEqual([]);
    }
  });

  // The window is in front already: nothing to raise, so none of the 2.9 s of raising (live 2026-12-16, open_app of Paint).
  it('a window already in front is answered at once: no raise, no key, the same reply fields', () => {
    for (const run of [r.alreadyFrontByHandle, r.alreadyFrontByPid]) {
      expect(run.reply).toMatchObject({ success: true, foreground: true, owned: false });
      expect(run.calls).toEqual([]);
      expect(run.sent).toEqual([]);
    }
    expect(r.alreadyFrontByHandle.reply.handle).toBe(7003);
    expect(r.alreadyFrontByPid.reply.handle).toBe(100);
  });

  it('a minimized window is raised even when it is the last foreground window', () => {
    expect(r.minimizedFront.calls.filter(c => c.startsWith('ShowWindow'))).toEqual(['ShowWindow 100 9']);
  });

  it('once the flyout has closed its title is "not found"', () => {
    expect(r.flyoutClosed.reply).toMatchObject({ success: false });
    expect(r.flyoutClosed.reply.error).toContain('Window not found');
  });
});
