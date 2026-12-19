/**
 * ps-bridge.ps1 `exact` (a step of a batch, core/exact-names.ts): invoke-element and deliver-to-window act only on an
 * element named exactly as asked. Traced run, 2026-12-18: `invoke "Blue"` as the first step of a batch pressed Paint's
 * "Blue-gray" swatch and the rest of the batch drew with the wrong colour. The bridge runs here for real, against fake
 * elements and windows (helpers/ps-bridge-harness.ts): nothing reaches the desktop.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { INVOKE_FUNCTIONS, INVOKE_SETUP, runPsJson } from './helpers/ps-bridge-harness';

type Miss = { success: boolean; reason?: string; inexact?: boolean; candidates?: Array<{ name: string; controlType: string }>; method?: string };
type Run = { reply: Miss; pressed: string[]; value?: string };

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
`;

describe.runIf(process.platform === 'win32')('ps-bridge invoke-element exact (run for real, fake elements)', () => {
  const CASES = {
    fuzzy: `Try-Invoke @((Swatch 'Blue-gray' 'gray')) @{ name = 'Blue'; action = 'click' }`,
    exact: `Try-Invoke @((Swatch 'Blue-gray' 'gray')) @{ name = 'Blue'; action = 'click'; exact = $true }`,
    exactHit: `Try-Invoke @((Swatch 'Blue-gray' 'gray'), (Swatch 'Blue' 'blue')) @{ name = 'Blue'; action = 'click'; exact = $true }`,
    exactCase: `Try-Invoke @((Swatch 'Blue-gray' 'gray')) @{ name = '  blue-GRAY '; action = 'click'; exact = $true }`,
    bestPass: `Try-Invoke @((Swatch 'Light Blue' 'light'), (Swatch 'Blue-gray' 'gray')) @{ name = 'Blue'; action = 'click'; exact = $true }`,
    nothing: `Try-Invoke @((Swatch 'Red' 'red')) @{ name = 'Blue'; action = 'click'; exact = $true }`,
    setPartial: `Try-Set 'File name:' @{ name = 'File'; action = 'set-value'; value = 'a.txt'; exact = $true }`,
    setFuzzy: `Try-Set 'File name:' @{ name = 'File'; action = 'set-value'; value = 'a.txt' }`,
    setExact: `Try-Set 'File name:' @{ name = 'file name'; action = 'set-value'; value = 'a.txt'; exact = $true }`,
  };
  const keys = Object.keys(CASES) as Array<keyof typeof CASES>;
  let r: Record<keyof typeof CASES, Run>;
  beforeAll(() => {
    const out = runPsJson(INVOKE_FUNCTIONS, SETUP, keys.map(k => CASES[k])) as Run[];
    r = Object.fromEntries(keys.map((k, i) => [k, out[i]])) as typeof r;
  }, 120_000);

  it('without the flag a name the element starts with is pressed, as before', () => {
    expect(r.fuzzy.reply.success).toBe(true);
    expect(r.fuzzy.pressed).toEqual(['gray']);
  });

  it('with it, "Blue" does not press "Blue-gray": an inexact miss that lists it, and nothing is done', () => {
    expect(r.exact.reply).toMatchObject({ success: false, reason: 'ambiguous', inexact: true, candidates: [{ name: 'Blue-gray', controlType: 'ControlType.ListItem' }] });
    expect(r.exact.pressed).toEqual([]);
  });

  it('the element named exactly that is pressed, and so is one that differs only in case and padding', () => {
    expect(r.exactHit.reply.success).toBe(true);
    expect(r.exactHit.pressed).toEqual(['blue']);
    expect(r.exactCase.reply.success).toBe(true);
    expect(r.exactCase.pressed).toEqual(['gray']);
  });

  it('only the best partial matches are listed: the one that starts with the name, not the one that contains it', () => {
    expect(r.bestPass.reply.candidates?.map(c => c.name)).toEqual(['Blue-gray']);
    expect(r.bestPass.pressed).toEqual([]);
  });

  it('no match at all is still "not found"', () => {
    expect(r.nothing.reply).toMatchObject({ success: false, reason: 'not_found' });
  });

  it('set-value: a field whose name only starts with the one asked for is not written; without the flag, and by its whole name, it is', () => {
    expect(r.setPartial.reply).toMatchObject({ success: false, reason: 'ambiguous', inexact: true, candidates: [{ name: 'File name:' }] });
    expect(r.setPartial.value).toBe('old');
    expect(r.setFuzzy.reply.success).toBe(true);
    expect(r.setFuzzy.value).toBe('a.txt');
    // A label's trailing colon and the case are not part of the name, as in every other comparison of the bridge.
    expect(r.setExact.reply.success).toBe(true);
    expect(r.setExact.value).toBe('a.txt');
  });
});

describe.runIf(process.platform === 'win32')('ps-bridge deliver-to-window exact (run for real, fake windows)', () => {
  const DELIVER = `
function Get-PidWindowCandidates { param([int]$wpid) return ,@($script:Roots | ForEach-Object { [pscustomobject]@{ Handle = [IntPtr]$_; Aux = $false; Owned = $false } }) }
function Deliver([hashtable]$cmd) {
  $script:Roots = @(100); [Win32UIA]::Foreground = 999
  [ClawdMsg]::Classes[100] = 'WindowsForms10.Window.8.app.0.1'; [ClawdMsg]::Kids[100] = [long[]]@(102)
  [ClawdMsg]::Classes[102] = 'WindowsForms10.BUTTON.app.0.1'; [ClawdMsg]::Texts[102] = '&Save draft'
  $r = Cmd-DeliverToWindow ([pscustomobject]$cmd)
  '{"reply":' + (ConvertTo-Json -InputObject $r -Compress -Depth 4) + ',"calls":' + (ConvertTo-Json -InputObject @([Win32UIA]::Calls) -Compress) + '}'
}`;
  it('a button whose text only contains the name gets no click with exact; it does without, and by its whole name', () => {
    const [fuzzy, exact, whole] = runPsJson(['Cmd-DeliverToWindow', 'Find-DeliverControl'], DELIVER, [
      `Deliver @{ processId = 7; name = 'save'; click = $true }`,
      `Deliver @{ processId = 7; name = 'save'; click = $true; exact = $true }`,
      `Deliver @{ processId = 7; name = 'save DRAFT'; click = $true; exact = $true }`,
    ]) as Array<{ reply: { success: boolean; reason?: string; method?: string }; calls: string[] }>;
    expect(fuzzy.reply).toMatchObject({ success: true, method: 'BM_CLICK' });
    expect(exact.reply).toMatchObject({ success: false, reason: 'no-control' });
    expect(exact.calls.filter(c => c.startsWith('Post '))).toEqual([]);
    expect(whole.reply).toMatchObject({ success: true, method: 'BM_CLICK' });
  }, 120_000);
});
