import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isStoppedNow, stoppedFile, watchStop } from '../src/voice/stop-watch';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-stop-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('watchStop', () => {
  it('calls back once when stopped.json appears, not before', async () => {
    const on = vi.fn();
    const end = watchStop(dir, on, 10);
    await new Promise(r => setTimeout(r, 40));
    expect(on).not.toHaveBeenCalled();
    fs.writeFileSync(stoppedFile(dir), '{}');
    await vi.waitFor(() => expect(on).toHaveBeenCalledTimes(1));
    await new Promise(r => setTimeout(r, 40));
    expect(on).toHaveBeenCalledTimes(1);
    end();
  });
  it('the returned function ends the watching', async () => {
    const on = vi.fn();
    watchStop(dir, on, 10)();
    fs.writeFileSync(stoppedFile(dir), '{}');
    await new Promise(r => setTimeout(r, 50));
    expect(on).not.toHaveBeenCalled();
    expect(isStoppedNow(dir)).toBe(true);
  });
});
