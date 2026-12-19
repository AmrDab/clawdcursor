/**
 * The speech models, kept under ~/.clawdcursor/voice/models: NVIDIA Parakeet TDT 0.6b v3 (int8, sherpa-onnx format, 25
 * languages) and, if the person picks it from the pill's menu, the English-only 110M one. They come from sherpa-onnx's own
 * GitHub release (k2-fsa/sherpa-onnx, tag asr-models). Nothing is downloaded without a yes; a download is checked against the size and SHA-256 that GitHub
 * lists for the release asset, and a partial one is resumed (or redone) on the next run.
 */
import { execFile } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { system32 } from '../hosts';

const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';

export interface ModelAsset {
  name: string;
  url: string;
  /** Exact byte size and SHA-256 of the file as published (GitHub's release-asset digest). */
  size: number;
  sha256: string;
  /** The folder inside the archive, which is moved into the models folder as it is. */
  dir: string;
}

export const PARAKEET_DIR = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';
export const PARAKEET: ModelAsset = {
  name: `${PARAKEET_DIR}.tar.bz2`,
  url: `${RELEASE}/${PARAKEET_DIR}.tar.bz2`,
  size: 488_251_891,
  sha256: 'a2bc508667e1016024d4a335627c1f3d866a0b9e70a2279fed299b18e756e3d1',
  dir: PARAKEET_DIR,
};

/** What the extracted Parakeet folder takes on disk, about. */
export const PARAKEET_DISK_MB = 640;

/**
 * The 110M English Parakeet (transducer, NeMo): faster, a little less accurate (Open ASR average WER 7.49 against the 0.6b's 6.34).
 * Its folder carries the archive's name and holds encoder.int8.onnx, decoder.int8.onnx, joiner.int8.onnx and tokens.txt (plus an
 * empty test_wavs); it loads as nemo_transducer, like the 0.6b. Files are still found by pattern (speechPaths).
 */
export const PARAKEET_110M_DIR = 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8';
export const PARAKEET_110M: ModelAsset = {
  name: `${PARAKEET_110M_DIR}.tar.bz2`,
  url: `${RELEASE}/${PARAKEET_110M_DIR}.tar.bz2`,
  size: 108_035_095,
  sha256: 'f628312e9fdf8686374cb01a69425c41732529d540860311f16f37cbc32cfe9b',
  dir: PARAKEET_110M_DIR,
};

/** A speech model the person may use, most accurate first (the order of the menu, and of the fallback at start). */
export interface SpeechModel { id: string; label: string; hint: string; asset: ModelAsset }
export const SPEECH_MODELS: SpeechModel[] = [
  { id: 'parakeet-0.6b', label: 'Parakeet 0.6B v3', hint: '25 languages, most accurate', asset: PARAKEET },
  { id: 'parakeet-110m', label: 'Parakeet 110M', hint: 'English only, smaller, faster', asset: PARAKEET_110M },
];
/** The model used when the default is too slow on this PC (English only). */
export const FASTER_MODEL_ID = 'parakeet-110m';
export const DEFAULT_MODEL_ID = 'parakeet-0.6b';
/** Is the system language English? (Intl locale "en", "en-US" ...) The 110M model understands English only. */
export function isEnglishLocale(locale: string = Intl.DateTimeFormat().resolvedOptions().locale): boolean {
  return /^en(?:[-_]|$)/i.test(locale);
}
export const speechModel = (id: string): SpeechModel | undefined => SPEECH_MODELS.find(m => m.id === id);

export interface ModelPaths { encoder: string; decoder: string; joiner: string; tokens: string }

export function voiceDir(dataDir: string): string { return path.join(dataDir, 'voice'); }
export function modelsDir(dataDir: string): string { return path.join(voiceDir(dataDir), 'models'); }

export function modelPaths(dataDir: string): ModelPaths {
  const dir = path.join(modelsDir(dataDir), PARAKEET_DIR);
  return {
    encoder: path.join(dir, 'encoder.int8.onnx'), decoder: path.join(dir, 'decoder.int8.onnx'), joiner: path.join(dir, 'joiner.int8.onnx'),
    tokens: path.join(dir, 'tokens.txt')
  };
}

/**
 * The files of an installed speech model, found by pattern in its folder (the int8 files when there are both kinds); null when
 * the folder or one of the four files is not there. (An extracted folder is moved in only once it is whole.)
 */
export function speechPaths(dataDir: string, id: string): ModelPaths | null {
  const m = speechModel(id);
  if (!m) return null;
  const dir = path.join(modelsDir(dataDir), m.asset.dir);
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return null; }
  const pick = (re: RegExp): string | null => {
    const hit = names.filter(n => re.test(n));
    const best = hit.find(n => /int8/i.test(n)) ?? hit[0];
    return best ? path.join(dir, best) : null;
  };
  const encoder = pick(/^encoder.*\.onnx$/i), decoder = pick(/^decoder.*\.onnx$/i), joiner = pick(/^joiner.*\.onnx$/i), tokens = pick(/^tokens.*\.txt$/i);
  return encoder && decoder && joiner && tokens ? { encoder, decoder, joiner, tokens } : null;
}

/** The ids of the speech models in place, most accurate first. */
export function installedSpeech(dataDir: string): string[] {
  return SPEECH_MODELS.filter(m => speechPaths(dataDir, m.id)).map(m => m.id);
}

/** What realtime needs downloaded: nothing when any speech model is in place, else the most accurate one. */
export function missingModels(dataDir: string): ModelAsset[] {
  return installedSpeech(dataDir).length ? [] : [PARAKEET];
}

export const mb = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;

/**
 * Download `asset` to `dest` through `<dest>.part`. A part left by an earlier run is resumed with a Range request; if
 * the server answers with the whole file instead (200), it is rewritten from the start. When the finished file's size
 * or SHA-256 is wrong the part is deleted and this throws: the next run starts clean.
 */
export async function downloadAsset(asset: ModelAsset, dest: string, o: { fetch?: FetchFn; onProgress?(done: number, total: number): void } = {}): Promise<void> {
  const doFetch: FetchFn = o.fetch ?? ((u, i) => fetch(u, i));
  const part = `${dest}.part`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  if (have > asset.size) { fs.rmSync(part, { force: true }); have = 0; }

  if (have < asset.size) {
    let res = await doFetch(asset.url, have ? { headers: { Range: `bytes=${have}-` } } : undefined);
    if (res.status === 416) {   // the part cannot be continued: start over
      await res.body?.cancel();
      fs.rmSync(part, { force: true }); have = 0;
      res = await doFetch(asset.url);
    }
    if (res.status !== 200 && res.status !== 206) throw new Error(`Download of ${asset.name} failed: HTTP ${res.status} from ${new URL(asset.url).host}.`);
    if (!res.body) throw new Error(`Download of ${asset.name} failed: empty response.`);
    const resumed = res.status === 206 && have > 0;
    if (!resumed) have = 0;
    let done = have;
    const body = Readable.fromWeb(res.body as never);
    body.on('data', (c: Buffer) => { done += c.length; o.onProgress?.(done, asset.size); });
    await pipeline(body, fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
  }

  const size = fs.statSync(part).size;
  const sha = await sha256File(part);
  if (size !== asset.size || sha !== asset.sha256) {
    fs.rmSync(part, { force: true });
    throw new Error(`${asset.name} did not match the published ${size !== asset.size ? `size (${size} bytes, expected ${asset.size})` : 'SHA-256'}: the partial file was deleted. Run the command again to download it afresh.`);
  }
  fs.renameSync(part, dest);
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    fs.createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

/** Unpack a .tar.bz2 with the system tar (Windows 10+ has one in System32; macOS and Linux have tar). */
export function systemTarExtract(archive: string, into: string): Promise<void> {
  const tar = process.platform === 'win32' ? system32('tar.exe') : 'tar';
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xjf', archive, '-C', into], { windowsHide: true, shell: false }, (err, _out, stderr) => err
      ? reject(new Error(unpackFailure(path.basename(archive), archive, `${err.message}\n${stderr ?? ''}`, process.platform)))
      : resolve());
  });
}

/** Why an unpack failed, in words: on Linux the usual cause is no bzip2 program (tar needs it for .tar.bz2). */
export function unpackFailure(name: string, archive: string, detail: string, platform: string): string {
  if (platform !== 'win32' && /bzip2/i.test(detail)) {
    return `Could not unpack ${name}: it needs the bzip2 program, which is not installed. Install it (Debian or Ubuntu: sudo apt install bzip2; Fedora: sudo dnf install bzip2) and run clawdcursor realtime again. The archive is kept: ${archive}`;
  }
  return `Could not unpack ${name} with tar (${detail.split('\n')[0]}). The archive is kept: ${archive}`;
}

export interface FetchModelsDeps {
  fetch?: FetchFn;
  extract?(archive: string, into: string): Promise<void>;
  out(line: string): void;
}

/**
 * Download one asset into modelsDir, check it, unpack it and put its folder in place; the archive is deleted once unpacked.
 * The folder inside the archive is expected to be `asset.dir`; failing that, the only folder in it is used (a model whose
 * archive was not seen when this was written).
 */
export function installAsset(dataDir: string, asset: ModelAsset, d: { fetch?: FetchFn; extract?: FetchModelsDeps['extract']; onProgress?(done: number, total: number): void; onVerified?(): void }): Promise<void> {
  // One download per asset at a time: a second request (the automatic faster model and a menu download, say) joins the one in
  // flight and gets its progress, instead of writing the same .part file and failing the hash check.
  const key = path.join(modelsDir(dataDir), asset.name);
  const running = installing.get(key);
  if (running) {
    if (d.onProgress) running.listeners.add(d.onProgress);
    return running.done;
  }
  const entry: { done: Promise<void>; listeners: Set<(done: number, total: number) => void> } = { done: Promise.resolve(), listeners: new Set() };
  if (d.onProgress) entry.listeners.add(d.onProgress);
  entry.done = installAssetOnce(dataDir, asset, { ...d, onProgress: (done, total) => { for (const l of [...entry.listeners]) l(done, total); } })
    .finally(() => { installing.delete(key); });
  installing.set(key, entry);
  return entry.done;
}
const installing = new Map<string, { done: Promise<void>; listeners: Set<(done: number, total: number) => void> }>();

async function installAssetOnce(dataDir: string, asset: ModelAsset, d: { fetch?: FetchFn; extract?: FetchModelsDeps['extract']; onProgress?(done: number, total: number): void; onVerified?(): void }): Promise<void> {
  const root = modelsDir(dataDir);
  fs.mkdirSync(root, { recursive: true });
  const extract = d.extract ?? systemTarExtract;
  const dest = path.join(root, asset.name);
  await downloadAsset(asset, dest, { fetch: d.fetch, onProgress: d.onProgress });
  if (!asset.name.endsWith('.tar.bz2')) return;
  d.onVerified?.();
  const tmp = fs.mkdtempSync(path.join(root, '.unpack-'));
  try {
    await extract(dest, tmp);
    let unpacked = path.join(tmp, asset.dir);
    if (!fs.existsSync(unpacked)) {
      const dirs = fs.readdirSync(tmp, { withFileTypes: true }).filter(e => e.isDirectory());
      if (dirs.length === 1) unpacked = path.join(tmp, dirs[0].name);
    }
    if (!fs.readdirSync(unpacked, { withFileTypes: true }).some(e => /^tokens.*\.txt$/i.test(e.name))) throw new Error(`${asset.name} did not contain ${asset.dir}/tokens.txt.`);
    const final = path.join(root, asset.dir);
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(unpacked, final);
    fs.rmSync(dest, { force: true });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** Download what `missing` lists into modelsDir and put it in place. Each archive is deleted once unpacked. */
export async function fetchModels(dataDir: string, missing: ModelAsset[], d: FetchModelsDeps): Promise<void> {
  for (const asset of missing) {
    d.out(`Downloading ${asset.name} (${mb(asset.size)}) from github.com/k2-fsa/sherpa-onnx ...`);
    let lastPct = -10;
    await installAsset(dataDir, asset, { fetch: d.fetch, extract: d.extract, onVerified: () => d.out('Verified. Unpacking ...'), onProgress: (done, total) => {
      const pct = Math.floor((done / total) * 100);
      if (asset.size > 50_000_000 && pct >= lastPct + 10) { lastPct = pct; d.out(`  ${pct}%`); }
    } });
  }
}
