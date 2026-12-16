import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { KWS, KWS_DIR, missingModels, PARAKEET, wakePaths } from '../src/voice/models';
import { WAKE_LABEL, createWake, keywordsText } from '../src/voice/wake';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-wake-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('the wake-word model asset', () => {
  it('is pinned: the release URL, byte size and SHA-256 from the release checksum', () => {
    expect(KWS.url).toBe(`https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/${KWS_DIR}.tar.bz2`);
    expect(KWS.size).toBe(17_626_723);
    expect(KWS.sha256).toBe('f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a');
    expect(KWS.dir).toBe(KWS_DIR);
  });
  it('a fresh data dir is missing both models; each one present drops out of the list', () => {
    expect(missingModels(dir)).toEqual([PARAKEET, KWS]);
    const w = wakePaths(dir);
    fs.mkdirSync(path.dirname(w.tokens), { recursive: true });
    for (const f of [w.encoder, w.decoder, w.joiner, w.tokens]) fs.writeFileSync(f, 'x');
    expect(missingModels(dir)).toEqual([PARAKEET]);
  });
});

describe('the keywords', () => {
  it('two spellings of "hey realtime", one label, boost and threshold', () => {
    const lines = keywordsText().trim().split('\n');
    expect(lines).toEqual([
      `▁HE Y ▁RE AL TI ME :2 #0.25 @${WAKE_LABEL}`,
      `▁HE Y ▁RE AL ▁TIME :2 #0.25 @${WAKE_LABEL}`,
    ]);
  });
});

describe('createWake, with a fake spotter', () => {
  function fake() {
    const state = { ready: 0, hit: false, resets: 0, config: null as any, fed: 0 };
    class Spotter {
      constructor(c: unknown) { state.config = c; }
      createStream() { return { acceptWaveform: (w: { samples: Float32Array }) => { state.fed += w.samples.length; state.ready = 2; } }; }
      isReady() { return state.ready > 0; }
      decode() { state.ready--; }
      getResult() { return state.hit && state.ready === 0 ? { keyword: WAKE_LABEL } : { keyword: '' }; }
      reset() { state.resets++; state.hit = false; }
    }
    return { state, req: () => ({ KeywordSpotter: Spotter }) };
  }
  it('writes the keywords file, hands the model files to the spotter, and answers true once per hit', () => {
    const f = fake();
    const paths = wakePaths(dir);
    const wake = createWake(f.req, paths, dir);
    expect(f.state.config.keywordsFile).toBe(path.join(dir, 'voice', 'wake-keywords.txt'));
    expect(fs.readFileSync(f.state.config.keywordsFile, 'utf8')).toBe(keywordsText());
    expect(f.state.config.modelConfig.transducer.encoder).toBe(paths.encoder);
    expect(wake.accept(new Float32Array(1600))).toBe(false);
    f.state.hit = true;
    expect(wake.accept(new Float32Array(1600))).toBe(true);
    expect(f.state.resets).toBe(1);
    expect(wake.accept(new Float32Array(1600))).toBe(false);
  });
});

// The real model and engine, when this machine has them (a live install does): the keywords load (a piece missing from
// tokens.txt would make the spotter throw) and ordinary speech does not trigger it.
const home = path.join(process.env.CLAWD_TEST_REAL_HOME ?? os.homedir(), '.clawdcursor');   // the real one: the test setup points os.homedir() at a temp dir
const real = fs.existsSync(wakePaths(home).tokens) && fs.existsSync(path.join(home, 'voice', 'deps', 'node_modules', 'sherpa-onnx-node'));
describe.skipIf(!real)('the real wake-word model', () => {
  it('loads with the keywords and stays quiet on the model\'s own test speech', async () => {
    const { createRequire } = await import('module');
    const req = createRequire(path.join(home, 'voice', 'deps', 'noop.js'));
    const wake = createWake(req as never, wakePaths(home), dir);
    const sherpa = req('sherpa-onnx-node') as { readWave(f: string): { samples: Float32Array } };
    const wav = sherpa.readWave(path.join(path.dirname(wakePaths(home).tokens), 'test_wavs', '1.wav'));
    let heard = false;
    for (let i = 0; i < wav.samples.length; i += 1600) heard = wake.accept(wav.samples.subarray(i, i + 1600)) || heard;
    expect(heard).toBe(false);
  }, 60_000);
});
