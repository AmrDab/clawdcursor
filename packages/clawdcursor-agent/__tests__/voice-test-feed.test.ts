import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { watchTestFeed } from '../src/voice/test-feed';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
describe('watchTestFeed', () => {
  it('only lines appended after the start, complete ones only; a file that appears later is read from its start', async () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'feed-')), 'feed.txt');
    fs.writeFileSync(f, 'old line\n');
    const got: string[] = [];
    const stop = watchTestFeed(f, l => got.push(l), 10);
    fs.appendFileSync(f, 'open pa');
    await wait(40);
    expect(got).toEqual([]);
    fs.appendFileSync(f, 'int\nsecond\n');
    await wait(60);
    expect(got).toEqual(['open paint', 'second']);
    stop();
    const g = path.join(path.dirname(f), 'later.txt');
    const got2: string[] = [];
    const stop2 = watchTestFeed(g, l => got2.push(l), 10);
    await wait(30);
    fs.writeFileSync(g, 'hello\n');
    await wait(60);
    expect(got2).toEqual(['hello']);
    stop2();
  });
});
