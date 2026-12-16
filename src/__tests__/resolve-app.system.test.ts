/**
 * The bridge's resolve-app / start-app (open_app's lookup and launch without a cold powershell.exe), run for real in PowerShell
 * with a fake Get-StartApps: the Start-menu entries match by exact name (any case), the list is read once and kept, a miss
 * reads it again only when it is a minute old, and a name that resolved is remembered. No app is started.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { runPsJson } from './helpers/ps-bridge-harness';

describe.runIf(process.platform === 'win32')('Cmd-ResolveApp / Cmd-StartApp', () => {
  let r: Array<Record<string, any>>;
  beforeAll(() => {
    const setup = `
$script:Calls = 0
$script:StartApps = $null; $script:StartAppsJob = $null; $script:StartAppsAsync = $null; $script:StartAppsAt = [DateTime]::MinValue
$script:StartTargets = @{}; $script:ResolvedApps = @{}
$script:Entries = @(@{ Name = 'Zorkpad'; AppID = 'Contoso.Zorkpad_abc!App' }, @{ Name = 'Zork Docs'; AppID = 'C:\\Docs\\zork.url' })
function Get-StartApps { $script:Calls++; foreach ($e in $script:Entries) { [pscustomobject]$e } }
function Run($name) { ConvertTo-Json -Compress -Depth 5 -InputObject (Cmd-ResolveApp ([pscustomobject]@{ name = $name })) }`;
    r = runPsJson(['Cmd-ResolveApp', 'Resolve-AppUncached', 'Get-StartAppList', 'Cmd-StartApp'], setup, [
      // exact name, any case; the list is read once for two lookups of different names
      `$a = Run 'zorkpad' | ConvertFrom-Json; $b = Run 'ZORK DOCS' | ConvertFrom-Json
       ConvertTo-Json -Compress -InputObject @{ a = $a.apps[0].appId; b = $b.apps[0].appId; calls = $script:Calls }`,
      // a fragment is no match
      `$x = Run 'Zork'; ConvertTo-Json -Compress -InputObject @{ reply = $x; calls = $script:Calls }`,
      // a miss within a minute of the read does not read the list again; one older than a minute does, and finds the new app
      `Run 'nothing-here-zz' | Out-Null; $c1 = $script:Calls
       $script:Entries += @{ Name = 'Newapp'; AppID = 'Contoso.Newapp_abc!App' }
       $early = Run 'Newapp'; $c2 = $script:Calls
       $script:StartAppsAt = [DateTime]::UtcNow.AddSeconds(-120)
       $late = Run 'Newapp' | ConvertFrom-Json
       ConvertTo-Json -Compress -InputObject @{ c1 = $c1; early = $early; c2 = $c2; late = $late.apps[0].appId; c3 = $script:Calls }`,
      // an empty name and an empty file are refused, nothing is started
      `ConvertTo-Json -Compress -InputObject @{ name = (Cmd-ResolveApp ([pscustomobject]@{ name = '' })).Count; start = (Cmd-StartApp ([pscustomobject]@{ file = '' })).success }`,
    ], { timeout: 90_000 }) as typeof r;
  }, 100_000);

  it('matches the exact name in any case and reads the Start-menu list once', () => {
    expect(r[0]).toMatchObject({ a: 'Contoso.Zorkpad_abc!App', b: 'C:\\Docs\\zork.url' });
    expect(r[0].calls).toBe(1);
  });
  it('a fragment of a name is not a match', () => {
    expect(r[1].reply).toBe('{}');
  });
  it('refreshes on a miss only when the list is a minute old', () => {
    expect(r[2].c1).toBe(1);
    expect(r[2].early).toBe('{}');
    expect(r[2].c2).toBe(1);
    expect(r[2].late).toBe('Contoso.Newapp_abc!App');
    expect(r[2].c3).toBe(2);
  });
  it('refuses an empty name and an empty file', () => {
    expect(r[3]).toMatchObject({ name: 0, start: false });
  });
});
