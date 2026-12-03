// A real process tree: a parent that starts a detached child and exits. The snapshot sees the child below the parent, and
// after the parent is gone the child is a survivor, found by its pid and start time and by the temp home in its command line.
// Only what this test started is killed.
import { describe, it, expect, afterAll, vi } from 'vitest';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { descendants, readTable, survivorsOf } from '../lib/leftovers';
import { sleep, waitFor } from '../lib/proc';

vi.useRealTimers();

describe('leftovers on a real process tree', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-leftovers-test-'));
  const started: number[] = [];
  afterAll(() => {
    for (const pid of started) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('snapshots the child below the parent, and lists it as a survivor once the parent exited', async () => {
    const pidFile = path.join(home, 'child.pid');
    const idle = 'setInterval(function () {}, 1000)';
    // The child's command line carries the home, like the agent browser's profile does.
    const parentSrc = `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(idle)}, ${JSON.stringify(path.join(home, "profile"))}], { detached: true, stdio: 'ignore' });`
      + `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref(); setInterval(function () {}, 1000);`;
    const parent = spawn(process.execPath, ['-e', parentSrc], { stdio: 'ignore', windowsHide: true });
    started.push(parent.pid!);
    const childPid = Number(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8'), 20_000, 'the child'));
    started.push(childPid);

    const table = await waitFor(async () => { const t = await readTable(); return t.some(r => r.pid === childPid) && t; }, 30_000, 'the table', 500);
    const below = descendants(table, parent.pid!);
    // Windows may also list the parent's console host below it (and keep it alive with the child): the child is what matters.
    const child = below.find(r => r.pid === childPid)!;
    expect(child).toBeDefined();
    expect(child.name.toLowerCase()).toMatch(/^node(\.exe)?$/);
    expect(child.mb).toBeGreaterThan(0);
    const tracked = [table.find(r => r.pid === parent.pid)!, ...below];

    parent.kill();   // the parent exits by itself; the child does not
    await waitFor(async () => !(await readTable()).some(r => r.pid === parent.pid), 30_000, 'the parent to exit', 500);
    await sleep(200);
    const after = await readTable();
    const left = survivorsOf(tracked, after, home + path.sep).map(r => r.pid);
    expect(left).toContain(childPid);
    expect(left).not.toContain(parent.pid);
    expect(left.every(pid => tracked.some(r => r.pid === pid))).toBe(true);
    // By the home alone, and a reused pid (another start time) is not a match by pid.
    expect(survivorsOf([], after, home + path.sep).map(r => r.pid)).toEqual([childPid]);
    expect(survivorsOf(tracked.map(r => ({ ...r, start: 'other' })), after, 'no-such-marker-anywhere')).toEqual([]);

    for (const pid of left) { started.push(pid); try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }   // exactly the survivors
    await waitFor(async () => survivorsOf(tracked, await readTable(), home + path.sep).length === 0, 30_000, 'the survivors to exit', 500);
  });
});
