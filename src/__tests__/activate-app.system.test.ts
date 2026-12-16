/** The bridge's activate-app refuses anything but a packaged app id before it asks the shell to start anything (run for real, no app is started). */
import { describe, it, expect } from 'vitest';
import { runPsJson } from './helpers/ps-bridge-harness';

describe.runIf(process.platform === 'win32')('Cmd-ActivateApp', () => {
  it('refuses ids that are not <PackageFamily>!<AppId>', () => {
    const r = runPsJson(['Cmd-ActivateApp'], '', [
      `ConvertTo-Json -Compress -InputObject (Cmd-ActivateApp ([pscustomobject]@{ appId = 'notepad.exe' }))`,
      `ConvertTo-Json -Compress -InputObject (Cmd-ActivateApp ([pscustomobject]@{ appId = 'A.B_c!App; calc' }))`,
      `ConvertTo-Json -Compress -InputObject (Cmd-ActivateApp ([pscustomobject]@{ appId = '' }))`,
    ], { timeout: 60_000 }) as Array<{ success: boolean; error?: string }>;
    for (const x of r) expect(x).toMatchObject({ success: false, error: 'not a packaged app id' });
  }, 70_000);
});
