/**
 * The speech models, kept under ~/.clawdcursor/voice/models: NVIDIA Parakeet TDT 0.6b v3 (int8, sherpa-onnx format, 25
 * languages). It comes from sherpa-onnx's own GitHub release (k2-fsa/sherpa-onnx,
 * tag asr-models). Nothing is downloaded without a yes; a download is checked against the size and SHA-256 that GitHub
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
const KWS_RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models';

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

/**
 * The wake-word model ("hey realtime"): sherpa-onnx's streaming keyword spotter, a 3.3M-parameter zipformer trained on
 * GigaSpeech (Apache-2.0 per its model card), English, from the same GitHub release family. The SHA-256 is the one in the release's checksum.txt.
 */
export const KWS_DIR = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';
export const KWS: ModelAsset = {
  name: `${KWS_DIR}.tar.bz2`,
  url: `${KWS_RELEASE}/${KWS_DIR}.tar.bz2`,
  size: 17_626_723,
  sha256: 'f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a',
  dir: KWS_DIR,
};
export const KWS_DISK_MB = 25;
/** What the extracted Parakeet folder takes on disk, about. */
export const PARAKEET_DISK_MB = 640;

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

export interface WakePaths { encoder: string; decoder: string; joiner: string; tokens: string }
export function wakePaths(dataDir: string): WakePaths {
  const dir = path.join(modelsDir(dataDir), KWS_DIR);
  return {
    encoder: path.join(dir, 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx'), decoder: path.join(dir, 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx'),
    joiner: path.join(dir, 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx'), tokens: path.join(dir, 'tokens.txt'),
  };
}

/** Whether the model is not in place (an extracted folder is moved in only once it is whole, so presence is enough). */
export function missingModels(dataDir: string): ModelAsset[] {
  const p = modelPaths(dataDir);
  const missing: ModelAsset[] = [];
  if (![p.encoder, p.decoder, p.joiner, p.tokens].every(f => fs.existsSync(f))) missing.push(PARAKEET);
  const w = wakePaths(dataDir);
  if (![w.encoder, w.decoder, w.joiner, w.tokens].every(f => fs.existsSync(f))) missing.push(KWS);
  return missing;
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

/** Download what `missing` lists into modelsDir and put it in place. Each archive is deleted once unpacked. */
export async function fetchModels(dataDir: string, missing: ModelAsset[], d: FetchModelsDeps): Promise<void> {
  const root = modelsDir(dataDir);
  fs.mkdirSync(root, { recursive: true });
  const extract = d.extract ?? systemTarExtract;
  for (const asset of missing) {
    const dest = path.join(root, asset.name);
    d.out(`Downloading ${asset.name} (${mb(asset.size)}) from github.com/k2-fsa/sherpa-onnx ...`);
    let lastPct = -10;
    await downloadAsset(asset, dest, { fetch: d.fetch, onProgress: (done, total) => {
      const pct = Math.floor((done / total) * 100);
      if (asset.size > 50_000_000 && pct >= lastPct + 10) { lastPct = pct; d.out(`  ${pct}%`); }
    } });
    if (asset.name.endsWith('.tar.bz2')) {
      d.out('Verified. Unpacking ...');
      const tmp = fs.mkdtempSync(path.join(root, '.unpack-'));
      try {
        await extract(dest, tmp);
        const unpacked = path.join(tmp, asset.dir);
        if (!fs.existsSync(path.join(unpacked, 'tokens.txt'))) throw new Error(`${asset.name} did not contain ${asset.dir}/tokens.txt.`);
        const final = path.join(root, asset.dir);
        fs.rmSync(final, { recursive: true, force: true });
        fs.renameSync(unpacked, final);
        fs.rmSync(dest, { force: true });
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
  }
}
