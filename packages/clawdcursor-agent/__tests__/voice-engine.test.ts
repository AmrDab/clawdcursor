import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { createHook, createMicFactory, createRecognizer } from '../src/voice/engine';

const models = { encoder: 'e.onnx', decoder: 'd.onnx', joiner: 'j.onnx', tokens: 't.txt', vad: 'v.onnx' };

describe('recognizer (sherpa-onnx faked)', () => {
  function fakeSherpa(segments: number[][], text = 'open notepad') {
    const decoded: Float32Array[] = [];
    const queue = segments.map(s => Float32Array.from(s));
    const configs: unknown[] = [];
    class OfflineRecognizer {
      constructor(c: unknown) { configs.push(c); }
      createStream() { const st = { samples: new Float32Array(0), acceptWaveform: (w: { samples: Float32Array }) => { st.samples = w.samples; } }; return st; }
      async decodeAsync(s: { samples: Float32Array }) { decoded.push(s.samples); return { text: ` ${text} ` }; }
    }
    class Vad {
      constructor(c: unknown) { configs.push(c); }
      acceptWaveform() {} flush() {} clear() {}
      isEmpty() { return queue.length === 0; }
      front() { return { samples: queue[0] }; }
      pop() { queue.shift(); }
    }
    return { mod: { OfflineRecognizer, Vad }, decoded, configs };
  }

  it('loads Parakeet as a NeMo transducer and Silero from the model paths', () => {
    const f = fakeSherpa([]);
    createRecognizer(() => f.mod, models);
    expect(f.configs[0]).toMatchObject({ modelConfig: { transducer: { encoder: 'e.onnx', decoder: 'd.onnx', joiner: 'j.onnx' }, tokens: 't.txt', modelType: 'nemo_transducer' } });
    expect(f.configs[1]).toMatchObject({ sileroVad: { model: 'v.onnx' }, sampleRate: 16000 });
  });
  it('joins the speech segments the voice detector found and decodes them once; trims the text', async () => {
    const f = fakeSherpa([[1, 2], [3]]);
    const r = createRecognizer(() => f.mod, models);
    expect(await r.transcribe(new Float32Array(16000))).toBe('open notepad');
    expect(f.decoded).toHaveLength(1);
    expect(Array.from(f.decoded[0])).toEqual([1, 2, 3]);
  });
  it('returns "" without decoding when there is no speech', async () => {
    const f = fakeSherpa([]);
    const r = createRecognizer(() => f.mod, models);
    expect(await r.transcribe(new Float32Array(16000))).toBe('');
    expect(f.decoded).toHaveLength(0);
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

  describe('Start-menu mask for a Ctrl+Win chord', () => {
    const KEYS = { Escape: 1, Ctrl: 29, Meta: 3675, F24: 107 };
    const run = (platform: string, spec = 'Ctrl+Win') => {
      const u = Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn(), keyTap: vi.fn() });
      const hook = createHook(() => ({ uIOhook: u, UiohookKey: KEYS }), spec, platform);
      const seen: string[] = [];
      hook.start(e => seen.push(e));
      const ev = (keycode: number) => ({ keycode, ctrlKey: true, altKey: false, shiftKey: false, metaKey: true });
      return { u, seen, press: () => { u.emit('keydown', ev(29)); u.emit('keydown', ev(3675)); u.emit('keydown', ev(3675)); }, release: () => { u.emit('keyup', ev(3675)); u.emit('keyup', ev(29)); } };
    };
    it('taps F24 once per down on win32 and linux, which the tracker ignores', () => {
      for (const platform of ['win32', 'linux']) {
        const h = run(platform);
        h.press();
        expect(h.u.keyTap).toHaveBeenCalledTimes(1);
        expect(h.u.keyTap).toHaveBeenCalledWith(107);
        h.u.emit('keydown', { keycode: 107, ctrlKey: true, altKey: false, shiftKey: false, metaKey: true });   // our own tap arriving
        h.release();
        expect(h.seen).toEqual(['down', 'up']);
        h.press();
        expect(h.u.keyTap).toHaveBeenCalledTimes(2);
      }
    });
    it('does nothing on macOS, or when the chord has no Win/Cmd/Super', () => {
      const mac = run('darwin', 'Ctrl+Cmd');
      mac.press();
      expect(mac.seen).toEqual(['down']);
      expect(mac.u.keyTap).not.toHaveBeenCalled();
      const other = run('win32', 'Ctrl+Shift');
      expect(other.u.keyTap).not.toHaveBeenCalled();
    });
  });
});
