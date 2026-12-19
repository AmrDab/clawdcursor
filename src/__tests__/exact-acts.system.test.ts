/**
 * ps-bridge.ps1: a by-name act lands only on an element named exactly as asked (core/exact-names.ts). invoke-element and
 * deliver-to-window take no flag for it: a single call and a step of a batch reach the bridge the same way. Traced run,
 * 2026-12-18: `invoke "Blue"` pressed Paint's "Blue-gray" swatch and reported success. The bridge runs here for real,
 * against fake elements and windows (helpers/ps-bridge-harness.ts): nothing reaches the desktop.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { INVOKE_FUNCTIONS, INVOKE_SETUP, runPsJson } from './helpers/ps-bridge-harness';

type Miss = { success: boolean; reason?: string; inexact?: boolean; candidates?: Array<{ name: string; controlType: string }>; method?: string; value?: string; data?: { value?: string } };
type Run = { reply: Miss; pressed: string[]; value?: string; state?: string };

const SETUP = `${INVOKE_SETUP}
function Swatch([string]$name, [string]$id) { New-FakeEl -Name $name -Type ListItem -Patterns @{ Invoke = (New-InvokePattern $id) } }
function Try-Invoke([object[]]$els, [hashtable]$cmd) {
  $script:pressed = @()
  $reply = Invoke-Fake $els $cmd
  '{"reply":' + $reply + ',"pressed":' + (ConvertTo-Json -InputObject @($script:pressed) -Compress) + '}'
}
function Try-Set([string]$fieldName, [hashtable]$cmd) {
  $vp = New-ValuePattern 'old'
  $reply = Invoke-Fake @(New-FakeEl -Name $fieldName -Type Edit -Patterns @{ Value = $vp }) $cmd
  '{"reply":' + $reply + ',"pressed":[],"value":' + (ConvertTo-Json -InputObject ([string]$vp.Current.Value) -Compress) + '}'
}
# One element that every act could land on: whichever pattern an action uses, its state must not move on a partial name.
function Try-Act([string]$action) {
  $script:pressed = @()
  $ex = New-ExpandPattern 'Collapsed'; $sel = New-SelectionItemPattern
  $el = New-FakeEl -Name 'Dark mode' -Type ListItem -Patterns @{ Invoke = (New-InvokePattern 'dark'); ExpandCollapse = $ex; SelectionItem = $sel; Toggle = (New-TogglePattern 'Off') }
  $reply = Invoke-Fake @($el) @{ name = 'Dark'; action = $action }
  $state = [string]$ex.Current.ExpandCollapseState + '/' + [string]$sel.Current.IsSelected
  '{"reply":' + $reply + ',"pressed":' + (ConvertTo-Json -InputObject @($script:pressed) -Compress) + ',"state":"' + $state + '"}'
}
`;

describe.runIf(process.platform === 'win32')('ps-bridge invoke-element: an act needs the exact name (run for real, fake elements)', () => {
  const ACTS = ['click', 'focus', 'toggle', 'select', 'expand', 'collapse'];
  const CASES: Record<string, string> = {
    part: `Try-Invoke @((Swatch 'Blue-gray' 'gray')) @{ name = 'Blue'; action = 'click' }`,
    hit: `Try-Invoke @((Swatch 'Blue-gray' 'gray'), (Swatch 'Blue' 'blue')) @{ name = 'Blue'; action = 'click' }`,
    sameCase: `Try-Invoke @((Swatch 'Blue-gray' 'gray')) @{ name = '  blue-GRAY '; action = 'click' }`,
    accessKey: `Try-Invoke @((Swatch '&Blue' 'blue')) @{ name = 'blue'; action = 'click' }`,
    shortcut: `Try-Invoke @((Swatch ('Save' + [char]9 + 'Ctrl+S') 'save'), (Swatch 'Save as' 'saveas')) @{ name = 'save'; action = 'click' }`,
    ellipsis: `Try-Invoke @((Swatch ('Save As' + [char]0x2026) 'saveas'), (Swatch 'Save' 'save')) @{ name = 'save as'; action = 'click' }`,
    dots: `Try-Invoke @((Swatch 'Save As' 'saveas'), (Swatch 'Save As draft' 'draft')) @{ name = 'Save As...'; action = 'click' }`,
    bestPass: `Try-Invoke @((Swatch 'Light Blue' 'light'), (Swatch 'Blue-gray' 'gray')) @{ name = 'Blue'; action = 'click' }`,
    nothing: `Try-Invoke @((Swatch 'Red' 'red')) @{ name = 'Blue'; action = 'click' }`,
    setPartial: `Try-Set 'File name:' @{ name = 'File'; action = 'set-value'; value = 'a.txt' }`,
    setExact: `Try-Set 'File name:' @{ name = 'file name'; action = 'set-value'; value = 'a.txt' }`,
    readPartial: `Try-Set 'File name:' @{ name = 'File'; action = 'get-value' }`,
    ...Object.fromEntries(ACTS.map(a => [`act_${a}`, `Try-Act '${a}'`])),
  };
  const keys = Object.keys(CASES);
  let r: Record<string, Run>;
  beforeAll(() => {
    const out = runPsJson(INVOKE_FUNCTIONS, SETUP, keys.map(k => CASES[k])) as Run[];
    r = Object.fromEntries(keys.map((k, i) => [k, out[i]]));
  }, 120_000);

  it('"Blue" does not press "Blue-gray": an inexact miss that lists it, and nothing is done', () => {
    expect(r.part.reply).toMatchObject({ success: false, reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray', controlType: 'ControlType.ListItem' }] });
    expect(r.part.pressed).toEqual([]);
  });

  it('the element named exactly that is pressed; case, padding, an access-key "&" and a shortcut suffix aside', () => {
    expect(r.hit.reply.success).toBe(true);
    expect(r.hit.pressed).toEqual(['blue']);
    expect(r.sameCase.reply.success).toBe(true);
    expect(r.sameCase.pressed).toEqual(['gray']);
    expect(r.accessKey.pressed).toEqual(['blue']);
    expect(r.shortcut.pressed).toEqual(['save']);          // "Save\tCtrl+S" is "Save"; "Save as" is not
    expect(r.ellipsis.pressed).toEqual(['saveas']);        // "Save As…" is "Save As"
    expect(r.dots.pressed).toEqual(['saveas']);            // and "Save As..." asked for presses "Save As"
  });

  it.each(ACTS)('%s by a name the element only starts with does nothing', (action) => {
    const run = r[`act_${action}`];
    expect(run.reply).toMatchObject({ success: false, reason: 'ambiguous', inexact: true, candidates: [{ name: 'Dark mode' }] });
    expect(run.pressed).toEqual([]);
    expect(run.state).toBe('Collapsed/False');
  });

  it('only the best partial matches are listed: the one that starts with the name, not the one that contains it', () => {
    expect(r.bestPass.reply.candidates?.map(c => c.name)).toEqual(['Blue-gray']);
    expect(r.bestPass.pressed).toEqual([]);
  });

  it('no match at all is still "not found"', () => {
    expect(r.nothing.reply).toMatchObject({ success: false, reason: 'not_found' });
  });

  it('set-value: a field whose name only starts with the one asked for is not written; by its whole name it is', () => {
    expect(r.setPartial.reply).toMatchObject({ success: false, reason: 'ambiguous', inexact: true, candidates: [{ name: 'File name:' }] });
    expect(r.setPartial.value).toBe('old');
    // A label's trailing colon and the case are not part of the name, as in every other comparison of the bridge.
    expect(r.setExact.reply.success).toBe(true);
    expect(r.setExact.value).toBe('a.txt');
  });

  it('a read stays fuzzy: get-value by a partial name reads the field and changes nothing', () => {
    expect(r.readPartial.reply.success).toBe(true);
    expect(JSON.stringify(r.readPartial.reply)).toContain('"old"');
    expect(r.readPartial.value).toBe('old');
  });
});

describe.runIf(process.platform === 'win32')('ps-bridge deliver-to-window: the control needs the exact name (run for real, fake windows)', () => {
  const DELIVER = `
function Get-PidWindowCandidates { param([int]$wpid) return ,@($script:Roots | ForEach-Object { [pscustomobject]@{ Handle = [IntPtr]$_; Aux = $false; Owned = $false } }) }
function Deliver([hashtable]$cmd) {
  $script:Roots = @(100); [Win32UIA]::Foreground = 999
  [ClawdMsg]::Classes[100] = 'WindowsForms10.Window.8.app.0.1'; [ClawdMsg]::Kids[100] = [long[]]@(102)
  [ClawdMsg]::Classes[102] = 'WindowsForms10.BUTTON.app.0.1'; [ClawdMsg]::Texts[102] = '&Save draft'
  $r = Cmd-DeliverToWindow ([pscustomobject]$cmd)
  '{"reply":' + (ConvertTo-Json -InputObject $r -Compress -Depth 4) + ',"calls":' + (ConvertTo-Json -InputObject @([Win32UIA]::Calls) -Compress) + '}'
}`;
  it('a button whose text only contains the name gets no message; by its whole name it is clicked', () => {
    const [part, whole] = runPsJson(['Cmd-DeliverToWindow', 'Find-DeliverControl'], DELIVER, [
      `Deliver @{ processId = 7; name = 'save'; click = $true }`,
      `Deliver @{ processId = 7; name = 'save DRAFT'; click = $true }`,
    ]) as Array<{ reply: { success: boolean; reason?: string; method?: string }; calls: string[] }>;
    expect(part.reply).toMatchObject({ success: false, reason: 'no-control' });
    expect(part.calls.filter(c => c.startsWith('Post '))).toEqual([]);
    expect(whole.reply).toMatchObject({ success: true, method: 'BM_CLICK' });
  }, 120_000);
});
