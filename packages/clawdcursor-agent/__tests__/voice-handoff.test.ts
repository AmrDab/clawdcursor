import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHandoff, handoffFile, sweepStaleHandoffs } from '../src/voice/handoff';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-handoff-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('hand-off stamp file', () => {
  it('writes { runId, at } under run/handoff-<runId>.json, replacing the last one, and leaves no temp file', () => {
    const h = createHandoff(dir, 'voice-1');
    h.stamp(1000); h.stamp(2000);
    expect(JSON.parse(fs.readFileSync(handoffFile(dir, 'voice-1'), 'utf8'))).toEqual({ runId: 'voice-1', at: 2000 });
    expect(fs.readdirSync(path.join(dir, 'run'))).toEqual(['handoff-voice-1.json']);
  });
  it('clear removes it (and is fine when there is none)', () => {
    const h = createHandoff(dir, 'voice-1');
    h.clear();
    h.stamp(1);
    h.clear();
    expect(fs.existsSync(handoffFile(dir, 'voice-1'))).toBe(false);
  });
  it('sweeps only stamps older than a day', () => {
    createHandoff(dir, 'old').stamp(1); createHandoff(dir, 'new').stamp(1);
    const old = new Date(Date.now() - 2 * 86_400_000);
    fs.utimesSync(handoffFile(dir, 'old'), old, old);
    sweepStaleHandoffs(dir);
    expect(fs.existsSync(handoffFile(dir, 'old'))).toBe(false);
    expect(fs.existsSync(handoffFile(dir, 'new'))).toBe(true);
  });
});
