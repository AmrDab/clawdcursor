/**
 * The wake word, "hey realtime": sherpa-onnx's streaming keyword spotter (models.ts KWS) listening to the microphone while
 * realtime is dormant. It is open-vocabulary: a keyword is its BPE pieces, in a small text file. The pieces below are what
 * the model's own tokenizer makes of the two ways the phrase is spoken ("realtime", "real time"), written out once (the
 * archive has bpe.model but nothing here ships sentencepiece) and checked at load: a piece that is not in tokens.txt makes
 * the spotter fail to start. Both lines share one label.
 */
import * as fs from 'fs';
import * as path from 'path';
import { SAMPLE_RATE, type Requirer } from './engine';
import { voiceDir, type WakePaths } from './models';

export const WAKE_LABEL = 'hey_realtime';
export const WAKE_PHRASE = 'hey realtime';
const PIECES = ['▁HE Y ▁RE AL TI ME', '▁HE Y ▁RE AL ▁TIME'];
/** Boost for each token of the keyword, and the score the whole phrase needs. Tuned on a live run; these came from synthesized speech. */
export const WAKE_BOOST = 2.0;
export const WAKE_THRESHOLD = 0.25;

export function keywordsText(boost = WAKE_BOOST, threshold = WAKE_THRESHOLD): string {
  return `${PIECES.map(p => `${p} :${boost} #${threshold} @${WAKE_LABEL}`).join('\n')}\n`;
}

/** One continuous stream of microphone audio in, true each time the phrase is heard. */
export interface WakeWord { accept(samples: Float32Array): boolean; reset(): void }

interface KwsStream { acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void }
interface KwsSpotter { createStream(): KwsStream; isReady(s: KwsStream): boolean; decode(s: KwsStream): void; getResult(s: KwsStream): { keyword?: string }; reset(s: KwsStream): void }
interface SherpaKws { KeywordSpotter: new (c: unknown) => KwsSpotter }

export function createWake(req: Requirer, models: WakePaths, dataDir: string, o: { boost?: number; threshold?: number } = {}): WakeWord {
  const sherpa = req('sherpa-onnx-node') as SherpaKws;
  const keywordsFile = path.join(voiceDir(dataDir), 'wake-keywords.txt');
  fs.mkdirSync(path.dirname(keywordsFile), { recursive: true });
  fs.writeFileSync(keywordsFile, keywordsText(o.boost, o.threshold));
  const spotter = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: { transducer: { encoder: models.encoder, decoder: models.decoder, joiner: models.joiner }, tokens: models.tokens, numThreads: 1, provider: 'cpu', debug: 0 },
    maxActivePaths: 4, numTrailingBlanks: 1, keywordsScore: 1.0, keywordsThreshold: o.threshold ?? WAKE_THRESHOLD, keywordsFile,
  });
  let stream = spotter.createStream();
  return {
    accept(samples) {
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
      let heard = false;
      while (spotter.isReady(stream)) {
        spotter.decode(stream);
        if (spotter.getResult(stream).keyword) { heard = true; spotter.reset(stream); }
      }
      return heard;
    },
    reset() { stream = spotter.createStream(); },
  };
}
