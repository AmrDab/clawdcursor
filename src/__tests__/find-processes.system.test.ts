/** The bridge's find-processes lists running processes by exact name, with a start time (run for real, read-only). */
import { describe, it, expect } from 'vitest';
import { runPsJson } from './helpers/ps-bridge-harness';

describe.runIf(process.platform === 'win32')('Cmd-FindProcesses', () => {
  it('finds this process by name, with its start time; an unknown or wildcard name finds nothing', () => {
    const r = runPsJson(['Cmd-FindProcesses'], '', [
      `ConvertTo-Json -Compress -Depth 4 -InputObject (Cmd-FindProcesses ([pscustomobject]@{ names = @('node') }))`,
      `ConvertTo-Json -Compress -Depth 4 -InputObject (Cmd-FindProcesses ([pscustomobject]@{ names = @('no-such-process-xyz', 'nod*', '') }))`,
    ], { timeout: 60_000 }) as Array<{ processes: Array<{ pid: number; name: string; started: number }> }>;
    const mine = r[0].processes.find(p => p.pid === process.pid);
    expect(mine).toBeTruthy();
    expect(mine!.name.toLowerCase()).toBe('node');
    expect(mine!.started).toBeGreaterThan(0);
    expect(r[1].processes).toEqual([]);
  }, 70_000);
});
