import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { WAKE_HOTWORDS, createHook, createMicFactory, createRecognizer, recognizerThreads } from '../src/voice/engine';

const models = { encoder: 'e.onnx', decoder: 'd.onnx', joiner: 'j.onnx', tokens: 't.txt' };

describe('recognizer threads', () => {
  it('one thread: more spin-wait (3.0 s of CPU for a 2.5 s decode on 4 threads, 0.47 s on one)', () => {
    expect([1, 2, 8, 22].map(c => recognizerThreads(c, {}))).toEqual([1, 1, 1, 1]);
  });
  it('CLAWD_VOICE_THREADS asks for more (2 to 4, and a core left free)', () => {
    expect(recognizerThreads(22, { CLAWD_VOICE_THREADS: '3' })).toBe(3);
    expect(recognizerThreads(22, { CLAWD_VOICE_THREADS: '12' })).toBe(4);
    expect(recognizerThreads(2, { CLAWD_VOICE_THREADS: '4' })).toBe(1);
    expect(recognizerThreads(22, { CLAWD_VOICE_THREADS: 'x' })).toBe(1);
  });
  it('is what the recognizer is loaded with', async () => {
    const configs: any[] = [];
    class OfflineRecognizer { constructor(c: unknown) { configs.push(c); } }
    await createRecognizer(() => ({ OfflineRecognizer }), models, 3);
    expect(configs[0].modelConfig.numThreads).toBe(3);
  });
});

describe('recognizer (sherpa-onnx faked)', () => {
  function fakeSherpa(text = 'open notepad') {
    const decoded: Float32Array[] = [];
    const configs: unknown[] = [];
    class OfflineRecognizer {
      constructor(c: unknown) { configs.push(c); }
      createStream() { const st = { samples: new Float32Array(0), acceptWaveform: (w: { samples: Float32Array }) => { st.samples = w.samples; } }; return st; }
      async decodeAsync(s: { samples: Float32Array }) { decoded.push(s.samples); return { text: ` ${text} ` }; }
    }
    return { mod: { OfflineRecognizer }, decoded, configs };
  }

  it('loads Parakeet as a NeMo transducer from the model paths, and no voice detector', async () => {
    const f = fakeSherpa();
    await createRecognizer(() => f.mod, models);
    expect(f.configs).toHaveLength(1);
    expect(f.configs[0]).toMatchObject({ modelConfig: { transducer: { encoder: 'e.onnx', decoder: 'd.onnx', joiner: 'j.onnx' }, tokens: 't.txt', modelType: 'nemo_transducer' } });
  });
  it('decodes the whole recording once and trims the text', async () => {
    const f = fakeSherpa();
    const r = await createRecognizer(() => f.mod, models);
    const audio = Float32Array.from([0, 0.1, -0.2, 0]);
    expect(await r.transcribe(audio)).toBe('open notepad');
    expect(f.decoded).toHaveLength(1);
    expect(Array.from(f.decoded[0])).toEqual(Array.from(audio));
  });
  it('returns "" for silence (the model returns no text) and for an empty recording without decoding', async () => {
    const f = fakeSherpa('');
    const r = await createRecognizer(() => f.mod, models);
    expect(await r.transcribe(new Float32Array(16000))).toBe('');
    expect(await r.transcribe(new Float32Array(0))).toBe('');
    expect(f.decoded).toHaveLength(1);
  });
});

describe('the wake check: beam search with a hotword on its own stream', () => {
  function sherpaWithStreams() {
    const streams: (string | undefined)[] = []; const configs: any[] = [];
    class OfflineRecognizer {
      constructor(c: unknown) { configs.push(c); }
      createStream(hw?: string) { streams.push(hw); return { acceptWaveform() {} }; }
      async decodeAsync() { return { text: 'hey realtime' }; }
    }
    return { mod: { OfflineRecognizer }, streams, configs };
  }
  it('with bpe.vocab beside the tokens: modified_beam_search; the wake stream gets the hotword, a command stream none', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-bpe-'));
    fs.writeFileSync(path.join(dir, 'bpe.vocab'), 'x');
    const f = sherpaWithStreams();
    const r = await createRecognizer(() => f.mod, { ...models, tokens: path.join(dir, 'tokens.txt') });
    await r.transcribe(new Float32Array(10));
    await r.transcribeWake!(new Float32Array(10));
    expect(f.configs[0]).toMatchObject({ decodingMethod: 'modified_beam_search', modelConfig: { modelingUnit: 'bpe', bpeVocab: path.join(dir, 'bpe.vocab') } });
    expect(f.streams).toEqual([undefined, WAKE_HOTWORDS]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('without bpe.vocab: greedy, and the wake check is a plain decode', async () => {
    const f = sherpaWithStreams();
    const r = await createRecognizer(() => f.mod, models);
    await r.transcribeWake!(new Float32Array(10));
    expect(f.configs[0].decodingMethod).toBeUndefined();
    expect(f.streams).toEqual([undefined]);
  });
});

describe('recognizer loading', () => {
  it('uses createAsync when sherpa has it: the event loop is not blocked and the constructor is never called', async () => {
    let constructed = 0; const created: unknown[] = [];
    class OfflineRecognizer {
      constructor() { constructed++; }
      static async createAsync(c: unknown) { created.push(c); return { createStream: () => ({ acceptWaveform() {} }), decodeAsync: async () => ({ text: 'hi' }) }; }
    }
    const r = await createRecognizer(() => ({ OfflineRecognizer }), models, 2);
    expect(constructed).toBe(0);
    expect(created).toHaveLength(1);
    expect(await r.transcribe(new Float32Array(10))).toBe('hi');
  });
  it('without createAsync it yields a tick before the blocking constructor, so what is queued runs first', async () => {
    const order: string[] = [];
    class OfflineRecognizer { constructor() { order.push('construct'); } createStream() { return { acceptWaveform() {} }; } async decodeAsync() { return { text: '' }; } }
    const p = createRecognizer(() => ({ OfflineRecognizer }), models);
    order.push('after call');
    await new Promise(r => setImmediate(r)); // let the yield pass
    await p;
    expect(order).toEqual(['after call', 'construct']);
  });
});

describe('microphone (decibri faked)', () => {
  it('opens only on start, at 16 kHz mono float32, and releases on stop', () => {
    const made: (EventEmitter & { stop: ReturnType<typeof vi.fn>; opts: unknown })[] = [];
    class Microphone extends EventEmitter { stop = vi.fn(); constructor(public opts: unknown) { super(); made.push(this as never); } }
    const newMic = createMicFactory(() => ({ Microphone }));
    const mic = newMic();
    expect(made).toHaveLength(0);
    const got: Float32Array[] = [];
    mic.start(c => got.push(c));
    expect(made[0].opts).toEqual({ sampleRate: 16000, channels: 1, dtype: 'float32' });
    const b = Buffer.alloc(8); b.writeFloatLE(0.5, 0); b.writeFloatLE(-1, 4);
    made[0].emit('data', b);
    expect(Array.from(got[0])).toEqual([0.5, -1]);
    mic.stop(); mic.stop();
    expect(made[0].stop).toHaveBeenCalled();
  });
});

describe('a microphone that dies', () => {
  const make = () => {
    const made: (EventEmitter & { stop: ReturnType<typeof vi.fn> })[] = [];
    class Microphone extends EventEmitter { stop = vi.fn(); constructor() { super(); made.push(this as never); } }
    const mic = createMicFactory(() => ({ Microphone }))();
    const lost: string[] = [];
    mic.onLost = w => lost.push(w);
    mic.start(() => {});
    return { made, mic, lost };
  };
  it('an error, or the stream ending, is reported once', () => {
    const e = make();
    e.made[0].emit('error', new Error('device unplugged'));
    e.made[0].emit('end');
    expect(e.lost).toEqual(['device unplugged']);
    const f = make();
    f.made[0].emit('end');
    expect(f.lost).toEqual(['the microphone stream ended']);
  });
  it('stopping it on purpose is not a loss', () => {
    const e = make();
    e.mic.stop();
    e.made[0].emit('end'); e.made[0].emit('close');
    expect(e.lost).toEqual([]);
  });
});

describe('keyboard hook (uiohook-napi faked)', () => {
  it('turns global key events into down / up / escape and releases the hook on stop', () => {
    const u = Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn(), keyTap: vi.fn() });
    const hook = createHook(() => ({ uIOhook: u, UiohookKey: { Space: 57, Escape: 1, Ctrl: 29, Alt: 56 } }), 'Ctrl+Alt+Space');
    const seen: string[] = [];
    hook.start(e => seen.push(e));
    expect(u.start).toHaveBeenCalled();
    const ev = (keycode: number) => ({ keycode, ctrlKey: true, altKey: true, shiftKey: false, metaKey: false });
    u.emit('keydown', ev(57)); u.emit('keydown', ev(1)); u.emit('keyup', ev(57));
    expect(seen).toEqual(['down', 'escape', 'up']);
    hook.stop();
    expect(u.stop).toHaveBeenCalled();
    expect(u.listenerCount('keydown')).toBe(0);
  });

  describe('a Ctrl+Win chord injects no key', () => {
    // Ctrl+Win+F24 is the Windows 11 touchpad on/off shortcut: a masking tap turned the touchpad off with every press.
    const KEYS = { Escape: 1, Ctrl: 29, Meta: 3675, F24: 107 };
    it('never calls keyTap, on any platform', () => {
      for (const platform of ['win32', 'linux', 'darwin']) {
        const u = Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn(), keyTap: vi.fn() });
        const hook = createHook(() => ({ uIOhook: u, UiohookKey: KEYS }), platform === 'darwin' ? 'Ctrl+Cmd' : 'Ctrl+Win', platform);
        const seen: string[] = [];
        hook.start(e => seen.push(e));
        const ev = (keycode: number) => ({ keycode, ctrlKey: true, altKey: false, shiftKey: false, metaKey: true });
        u.emit('keydown', ev(29)); u.emit('keydown', ev(3675)); u.emit('keyup', ev(3675)); u.emit('keyup', ev(29));
        expect(seen).toEqual(['arm', 'down', 'up']);
        expect(u.keyTap).not.toHaveBeenCalled();
      }
    });
  });
});
