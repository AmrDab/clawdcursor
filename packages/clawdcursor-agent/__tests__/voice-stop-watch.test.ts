import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isStoppedNow, stoppedBy, stoppedFile, watchStop } from '../src/voice/stop-watch';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-stop-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('who stopped', () => {
  it('the "by" of the file; empty when there is none or it is unreadable', () => {
    expect(stoppedBy(dir)).toBe('');
    fs.writeFileSync(stoppedFile(dir), JSON.stringify({ by: 'pill', pid: 1, at: 1 }));
    expect(stoppedBy(dir)).toBe('pill');
    fs.writeFileSync(stoppedFile(dir), 'not json');
    expect(stoppedBy(dir)).toBe('');
  });
  it('the callback gets it, and a stop cleared and made again calls again', async () => {
    const seen: string[] = [];
    const end = watchStop(dir, by => seen.push(by), 10);
    fs.writeFileSync(stoppedFile(dir), JSON.stringify({ by: 'pill' }));
    await vi.waitFor(() => expect(seen).toEqual(['pill']));
    fs.rmSync(stoppedFile(dir));
    await new Promise(r => setTimeout(r, 40));
    fs.writeFileSync(stoppedFile(dir), JSON.stringify({ by: 'cli' }));
    await vi.waitFor(() => expect(seen).toEqual(['pill', 'cli']));
    end();
  });
  it('a different stop over one still in force is reported too (clawdcursor stop after the pill stop)', async () => {
    const seen: string[] = [];
    const end = watchStop(dir, by => seen.push(by), 10);
    fs.writeFileSync(stoppedFile(dir), JSON.stringify({ by: 'pill', at: 1 }));
    await vi.waitFor(() => expect(seen).toEqual(['pill']));
    await new Promise(r => setTimeout(r, 40));
    expect(seen).toEqual(['pill']);                          // the same stop is not reported twice
    fs.writeFileSync(stoppedFile(dir), JSON.stringify({ by: 'cli', at: 2 }));
    await vi.waitFor(() => expect(seen).toEqual(['pill', 'cli']));
    end();
  });
});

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
