/** `clawdcursor realtime` hand-off: the hotkey's own release is not "the user is using the computer"; later input still is. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { __setIdleReaderForTests, userQuietForFront } from '../core/control';
import { __setHandoffDirForTests, handoffAt, handoffFile } from '../core/handoff';

let dir: string;
const RUN = 'voice-1234567890';
const stamp = (runId: string, at: number) => {
  fs.mkdirSync(path.join(dir, 'run'), { recursive: true });
  fs.writeFileSync(handoffFile(runId, dir), JSON.stringify({ runId, at }));
};
/** The OS says the last input was `agoMs` ago. */
const inputAgo = (agoMs: number) => __setIdleReaderForTests(async () => ({ tick: 99_999, idleMs: agoMs }));

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-')); __setHandoffDirForTests(dir); process.env.CLAWDCURSOR_RUN_ID = RUN; });
afterEach(() => { delete process.env.CLAWDCURSOR_RUN_ID; __setHandoffDirForTests(null); __setIdleReaderForTests(null); fs.rmSync(dir, { recursive: true, force: true }); });

describe('hand-off stamp', () => {
  it('with no stamp nothing changes: input 1 s ago is still the user', async () => {
    inputAgo(1000);
    expect(await userQuietForFront()).toBe(false);
  });
  it('excuses the input of the hotkey release itself', async () => {
    stamp(RUN, Date.now() - 1000);
    inputAgo(1000);   // the last input is the release
    expect(await userQuietForFront()).toBe(true);
  });
  it('excuses the key-up arriving up to 300 ms after the stamp', async () => {
    stamp(RUN, Date.now() - 1000);
    inputAgo(750);    // 250 ms after the release
    expect(await userQuietForFront()).toBe(true);
  });
  it('does not excuse input after that: touching the mouse again counts', async () => {
    stamp(RUN, Date.now() - 1000);
    inputAgo(400);    // 600 ms after the release
    expect(await userQuietForFront()).toBe(false);
  });
  it('does not excuse another run id', async () => {
    stamp('voice-other', Date.now() - 1000);
    inputAgo(1000);
    expect(await userQuietForFront()).toBe(false);
  });
  it('does not excuse a process with no run id (another client)', async () => {
    stamp(RUN, Date.now() - 1000);
    delete process.env.CLAWDCURSOR_RUN_ID;
    inputAgo(1000);
    expect(await userQuietForFront()).toBe(false);
  });
  it('a stamp whose runId does not match its file name, or is malformed, excuses nothing', () => {
    fs.mkdirSync(path.join(dir, 'run'), { recursive: true });
    fs.writeFileSync(handoffFile(RUN, dir), JSON.stringify({ runId: 'voice-other', at: 5 }));
    expect(handoffAt()).toBe(0);
    fs.writeFileSync(handoffFile(RUN, dir), 'not json');
    expect(handoffAt()).toBe(0);
  });
  it('a stamp dated in the future excuses nothing (beyond now + the slack)', async () => {
    stamp(RUN, Date.now() + 3_600_000);
    expect(handoffAt()).toBe(0);
    inputAgo(1000);
    expect(await userQuietForFront()).toBe(false);
    const near = Date.now() + 100;                  // clock skew inside the slack is still taken
    stamp(RUN, near);
    fs.utimesSync(handoffFile(RUN, dir), new Date(), new Date(Date.now() + 5000));
    expect(handoffAt()).toBe(near);
  });
  it('re-reads when a new release is stamped (cached by mtime)', () => {
    stamp(RUN, 111);
    expect(handoffAt()).toBe(111);
    expect(handoffAt()).toBe(111);
    fs.writeFileSync(handoffFile(RUN, dir), JSON.stringify({ runId: RUN, at: 222 }), { flag: 'w' });
    fs.utimesSync(handoffFile(RUN, dir), new Date(), new Date(Date.now() + 5000));
    expect(handoffAt()).toBe(222);
  });
});
