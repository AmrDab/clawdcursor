import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CLAUDE_MODELS, modelLabel, readRealtimeConfig, realtimeConfigPath, writeRealtimeConfig } from '../src/voice/config';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-cfg-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('realtime.json', () => {
  it('is in the data dir', () => { expect(realtimeConfigPath(dir)).toBe(path.join(dir, 'realtime.json')); });
  it('reads the agent and model', () => {
    fs.writeFileSync(realtimeConfigPath(dir), JSON.stringify({ agent: 'claude', model: 'sonnet' }));
    expect(readRealtimeConfig(dir)).toEqual({ agent: 'claude', model: 'sonnet' });
  });
  it('a missing, broken or odd file is {} or keeps only valid fields', () => {
    expect(readRealtimeConfig(dir)).toEqual({});
    fs.writeFileSync(realtimeConfigPath(dir), 'not json');
    expect(readRealtimeConfig(dir)).toEqual({});
    fs.writeFileSync(realtimeConfigPath(dir), JSON.stringify({ agent: 'gpt', model: 5 }));
    expect(readRealtimeConfig(dir)).toEqual({});
  });
  it('names the models the way the Ready line shows them', () => {
    expect(CLAUDE_MODELS.map(m => m.alias)).toEqual(['sonnet', 'opus', 'haiku']);
    expect(modelLabel('sonnet')).toBe('Sonnet 5.5');
    expect(modelLabel('opus')).toBe('Opus 5.5');
    expect(modelLabel('haiku')).toBe('Haiku 5.5');
    expect(modelLabel('claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
  });
});

describe('the wake word and microphone choices', () => {
  it('are read back: wake only when it is off, the microphone by name', () => {
    writeRealtimeConfig(dir, { agent: 'claude', model: 'opus', wake: false, mic: ' Headset ' });
    expect(readRealtimeConfig(dir)).toEqual({ agent: 'claude', model: 'opus', wake: false, mic: 'Headset' });
    writeRealtimeConfig(dir, { wake: true, mic: '' });
    expect(readRealtimeConfig(dir)).toEqual({});
  });
});

describe('the speech model choice', () => {
  it('is read back by id, and blank is nothing', () => {
    writeRealtimeConfig(dir, { speech: ' parakeet-110m ' });
    expect(readRealtimeConfig(dir)).toEqual({ speech: 'parakeet-110m' });
    writeRealtimeConfig(dir, { speech: '' });
    expect(readRealtimeConfig(dir)).toEqual({});
  });
});

describe('the speech model realtime picked itself', () => {
  it('is kept apart from the person\'s choice', () => {
    writeRealtimeConfig(dir, { speech: 'parakeet-0.6b', speechAuto: 'parakeet-110m' });
    expect(readRealtimeConfig(dir)).toEqual({ speech: 'parakeet-0.6b', speechAuto: 'parakeet-110m' });
    writeRealtimeConfig(dir, { speechAuto: ' ' });
    expect(readRealtimeConfig(dir)).toEqual({});
  });
});
