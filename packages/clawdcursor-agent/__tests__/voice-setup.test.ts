import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PARAKEET, PARAKEET_110M, PARAKEET_DIR, SPEECH_MODELS, isEnglishLocale, downloadAsset, fetchModels, installAsset, installedSpeech, missingModels, modelPaths, modelsDir, speechPaths, unpackFailure, type ModelAsset } from '../src/voice/models';
import { LOCK_DIR, VOICE_PACKAGES, depsDir, ensureVoiceModels, ensureVoicePackages, installArgs, installCommandText, missingPackages, npmOnPath, unsupportedReason, type SetupDeps } from '../src/voice/setup';

let dataDir: string;
beforeEach(() => { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-setup-')); });
afterEach(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });

function deps(o: { isTTY: boolean; answer?: boolean; npmExit?: number; installs?: boolean; fetch?: SetupDeps['fetch']; extract?: SetupDeps['extract'] }) {
  const lines: string[] = [];
  const asked: string[] = [];
  const npmCalls: string[][] = [];
  const fetchSpy = vi.fn(o.fetch ?? (async () => { throw new Error('no network expected'); }));
  const d: SetupDeps = {
    isTTY: o.isTTY, dataDir, platform: 'win32', arch: 'x64', out: l => lines.push(l),
    ask: async q => { asked.push(q); return o.answer ?? false; },
    npm: async args => {
      npmCalls.push(args);
      if (o.installs !== false) plantAll();
      return o.npmExit ?? 0;
    },
    fetch: fetchSpy as never, extract: o.extract,
  };
  return { d, lines, asked, npmCalls, fetchSpy, text: () => lines.join('\n') };
}
function plantPkg(pkg: string, version: string) {
  const dir = path.join(depsDir(dataDir), 'node_modules', pkg);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: pkg, version }));
}
const plantAll = () => Object.entries(VOICE_PACKAGES).forEach(([p, v]) => plantPkg(p, v));
function plantModels() {
  const p = modelPaths(dataDir);
  fs.mkdirSync(path.dirname(p.encoder), { recursive: true });
  for (const f of [p.encoder, p.decoder, p.joiner, p.tokens]) fs.writeFileSync(f, 'x');
}

describe('platform', () => {
  it('has a microphone build for Windows x64/arm64, macOS Apple silicon, Linux x64/arm64', () => {
    for (const [p, a] of [['win32', 'x64'], ['win32', 'arm64'], ['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']]) expect(unsupportedReason(p, a)).toBeNull();
  });
  it('says so on macOS Intel and 32-bit Windows, before anything is asked or downloaded', () => {
    expect(unsupportedReason('darwin', 'x64')).toMatch(/darwin-x64/);
    expect(unsupportedReason('win32', 'ia32')).toMatch(/win32-ia32/);
  });
});

describe('speech packages: ask before installing', () => {
  it('pins exact versions of exactly the three packages', () => {
    expect(Object.keys(VOICE_PACKAGES).sort()).toEqual(['decibri', 'sherpa-onnx-node', 'uiohook-napi']);
    for (const v of Object.values(VOICE_PACKAGES)) expect(v).toMatch(/^\d+\.\d+\.\d+$/);
  });
  it('are ready, with nothing asked or run, when installed at the pinned versions', async () => {
    plantAll();
    const m = deps({ isTTY: true });
    expect(await ensureVoicePackages(m.d, false)).toBe('ready');
    expect(m.asked).toEqual([]);
    expect(m.npmCalls).toEqual([]);
  });
  it('a different version counts as missing', () => {
    plantAll();
    plantPkg('decibri', '1.0.0');
    expect(missingPackages(dataDir)).toEqual([`decibri@${VOICE_PACKAGES.decibri}`]);
  });
  it('no terminal and no --yes: prints the exact npm command, installs nothing, fails', async () => {
    const m = deps({ isTTY: false });
    expect(await ensureVoicePackages(m.d, false)).toBe(1);
    expect(m.npmCalls).toEqual([]);
    expect(m.asked).toEqual([]);
    expect(m.text()).toContain(installCommandText(dataDir));
    expect(m.text()).toMatch(/npm ci --prefix .* --ignore-scripts --no-audit --no-fund/);
    expect(m.text()).toContain(depsDir(dataDir));
  });
  it('in a terminal a no installs nothing', async () => {
    const m = deps({ isTTY: true, answer: false });
    expect(await ensureVoicePackages(m.d, false)).toBe(1);
    expect(m.asked).toHaveLength(1);
    expect(m.asked[0]).toMatch(/\[y\/N\]/);
    expect(m.npmCalls).toEqual([]);
  });
  it('a yes copies the shipped lockfiles into the voice folder and runs npm ci there, install scripts off', async () => {
    const m = deps({ isTTY: true, answer: true });
    expect(await ensureVoicePackages(m.d, false)).toBe('ready');
    expect(m.npmCalls).toEqual([installArgs(dataDir)]);
    expect(m.npmCalls[0].slice(0, 1)).toEqual(['ci']);
    expect(m.npmCalls[0]).toContain('--ignore-scripts');
    expect(m.npmCalls[0][m.npmCalls[0].indexOf('--prefix') + 1]).toBe(depsDir(dataDir));
    for (const f of ['package.json', 'package-lock.json']) expect(fs.readFileSync(path.join(depsDir(dataDir), f), 'utf8')).toBe(fs.readFileSync(path.join(LOCK_DIR, f), 'utf8'));
  });
  it('the shipped lockfile pins the three packages and every platform package, with integrity hashes', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(LOCK_DIR, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string; integrity?: string }> };
    const pkg = JSON.parse(fs.readFileSync(path.join(LOCK_DIR, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies).toEqual(VOICE_PACKAGES);
    for (const [p, v] of Object.entries(VOICE_PACKAGES)) expect(lock.packages[`node_modules/${p}`].version).toBe(v);
    for (const n of ['sherpa-onnx-win-x64', 'sherpa-onnx-darwin-arm64', 'sherpa-onnx-linux-x64', '@decibri/decibri-win32-x64-msvc', '@decibri/decibri-darwin-arm64', '@decibri/decibri-linux-x64-gnu']) expect(lock.packages[`node_modules/${n}`]).toBeDefined();
    for (const [k, e] of Object.entries(lock.packages)) if (k) expect(e.integrity, k).toMatch(/^sha\d+-/);
  });
  it('--yes installs without asking', async () => {
    const m = deps({ isTTY: false });
    expect(await ensureVoicePackages(m.d, true)).toBe('ready');
    expect(m.asked).toEqual([]);
    expect(m.npmCalls).toHaveLength(1);
  });
  it('a failing npm prints the command to run by hand', async () => {
    const m = deps({ isTTY: true, answer: true, npmExit: 1, installs: false });
    expect(await ensureVoicePackages(m.d, false)).toBe(1);
    expect(m.text()).toMatch(/npm install failed.*\n\s+(copy|cp) [^\n]*\n\s+npm ci/);
  });
});

describe('speech models: ask before downloading', () => {
  it('are ready, with no network, when in place', async () => {
    plantModels();
    const m = deps({ isTTY: true });
    expect(await ensureVoiceModels(m.d, false)).toBe('ready');
    expect(m.fetchSpy).not.toHaveBeenCalled();
  });
  it('live under ~/.clawdcursor/voice/models: Parakeet\'s folder', () => {
    const p = modelPaths(dataDir);
    expect(p.encoder).toBe(path.join(dataDir, 'voice', 'models', PARAKEET_DIR, 'encoder.int8.onnx'));
    expect(p.tokens).toBe(path.join(modelsDir(dataDir), PARAKEET_DIR, 'tokens.txt'));
    expect(PARAKEET.url).toBe('https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2');
  });
  it('no terminal and no --yes: says what and how big, touches no network, fails', async () => {
    const m = deps({ isTTY: false });
    expect(await ensureVoiceModels(m.d, false)).toBe(1);
    expect(m.fetchSpy).not.toHaveBeenCalled();
    expect(m.asked).toEqual([]);
    expect(m.text()).toMatch(/488 MB/);
    expect(m.text()).toMatch(/Parakeet.*wake word/);
    expect(m.text()).not.toMatch(/keyword|small wake-word model/);
    expect(m.text()).toMatch(/640 MB on disk/);
    expect(m.text()).toContain(modelsDir(dataDir));
    expect(m.text()).toMatch(/Nothing was downloaded/);
    expect(missingModels(dataDir)).toHaveLength(1);
  });
  it('a no downloads nothing', async () => {
    const m = deps({ isTTY: true, answer: false });
    expect(await ensureVoiceModels(m.d, false)).toBe(1);
    expect(m.asked[0]).toMatch(/Download 488 MB now\? \[y\/N\]/);
    expect(m.fetchSpy).not.toHaveBeenCalled();
  });
  it('a yes starts at the Parakeet release asset; a download that fails its check installs nothing and says to run again', async () => {
    const m = deps({ isTTY: true, answer: true, fetch: async () => new Response('not the model', { status: 200 }) });
    expect(await ensureVoiceModels(m.d, false)).toBe(1);
    expect(m.fetchSpy).toHaveBeenCalledWith(PARAKEET.url, undefined);
    expect(m.text()).toMatch(/did not match the published.*Run the command again/);
    expect(missingModels(dataDir).map(a => a.name)).toEqual([PARAKEET.name]);
  });
  it('--yes downloads without asking', async () => {
    const m = deps({ isTTY: false, fetch: async () => new Response('x', { status: 500 }) });
    expect(await ensureVoiceModels(m.d, true)).toBe(1);
    expect(m.asked).toEqual([]);
    expect(m.fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('download: size, checksum, partial files', () => {
  const body = Buffer.from('0123456789'.repeat(100));
  const asset: ModelAsset = { name: 'm.bin', url: 'https://example.test/m.bin', size: body.length, sha256: createHash('sha256').update(body).digest('hex') };
  const dest = () => path.join(dataDir, 'm.bin');

  it('writes through a .part file, verifies, and renames into place', async () => {
    const fetch = vi.fn(async () => new Response(body, { status: 200 }));
    await downloadAsset(asset, dest(), { fetch });
    expect(fs.readFileSync(dest())).toEqual(body);
    expect(fs.existsSync(`${dest()}.part`)).toBe(false);
  });
  it('resumes a partial download with a Range request and appends', async () => {
    fs.writeFileSync(`${dest()}.part`, body.subarray(0, 400));
    const fetch = vi.fn(async (_u: string, init?: { headers?: Record<string, string> }) => {
      expect(init?.headers?.Range).toBe('bytes=400-');
      return new Response(body.subarray(400), { status: 206 });
    });
    await downloadAsset(asset, dest(), { fetch });
    expect(fs.readFileSync(dest())).toEqual(body);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('a server that ignores Range and sends the whole file (200) restarts the file', async () => {
    fs.writeFileSync(`${dest()}.part`, Buffer.from('stale partial bytes'));
    const fetch = vi.fn(async () => new Response(body, { status: 200 }));
    await downloadAsset(asset, dest(), { fetch });
    expect(fs.readFileSync(dest())).toEqual(body);
  });
  it('a 416 on resume redoes the download from the start', async () => {
    fs.writeFileSync(`${dest()}.part`, Buffer.from('garbage'));
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 416 }))
      .mockResolvedValueOnce(new Response(body, { status: 200 }));
    await downloadAsset(asset, dest(), { fetch: fetch as never });
    expect(fs.readFileSync(dest())).toEqual(body);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('a part that is already complete is verified without any network', async () => {
    fs.writeFileSync(`${dest()}.part`, body);
    const fetch = vi.fn();
    await downloadAsset(asset, dest(), { fetch: fetch as never });
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.readFileSync(dest())).toEqual(body);
  });
  it('a part bigger than the file is discarded and downloaded afresh', async () => {
    fs.writeFileSync(`${dest()}.part`, Buffer.concat([body, body]));
    const fetch = vi.fn(async () => new Response(body, { status: 200 }));
    await downloadAsset(asset, dest(), { fetch });
    expect(fs.readFileSync(dest())).toEqual(body);
  });
  it('a wrong checksum deletes the part, never installs the file, and says to run again', async () => {
    const bad = Buffer.from('x'.repeat(body.length));
    const fetch = vi.fn(async () => new Response(bad, { status: 200 }));
    await expect(downloadAsset(asset, dest(), { fetch })).rejects.toThrow(/SHA-256.*deleted.*again/);
    expect(fs.existsSync(dest())).toBe(false);
    expect(fs.existsSync(`${dest()}.part`)).toBe(false);
  });
  it('a short download (connection cut) fails the size check and leaves nothing half-installed', async () => {
    const fetch = vi.fn(async () => new Response(body.subarray(0, 500), { status: 200 }));
    await expect(downloadAsset(asset, dest(), { fetch })).rejects.toThrow(/size \(500 bytes/);
    expect(fs.existsSync(dest())).toBe(false);
  });
  it('an HTTP error is reported with the host', async () => {
    const fetch = vi.fn(async () => new Response('no', { status: 404 }));
    await expect(downloadAsset(asset, dest(), { fetch })).rejects.toThrow(/HTTP 404 from example.test/);
  });
  it('the published sizes and digests are the ones GitHub lists for the release', () => {
    expect(PARAKEET.size).toBe(488251891);
    expect(PARAKEET.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('unpacking the archive', () => {
  const arch = Buffer.from('fake archive');
  const fake: ModelAsset = { ...PARAKEET, size: arch.length, sha256: createHash('sha256').update(arch).digest('hex') };
  const extractWith = (files: string[]) => async (_archive: string, into: string) => {
    const dir = path.join(into, PARAKEET_DIR);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(dir, f), 'x');
  };

  it('moves the unpacked folder in once whole, and deletes the archive', async () => {
    await fetchModels(dataDir, [fake], { fetch: async () => new Response(arch, { status: 200 }), extract: extractWith(['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']), out: () => {} });
    const p = modelPaths(dataDir);
    for (const f of [p.encoder, p.decoder, p.joiner, p.tokens]) expect(fs.existsSync(f)).toBe(true);
    expect(fs.existsSync(path.join(modelsDir(dataDir), fake.name))).toBe(false);
    expect(fs.readdirSync(modelsDir(dataDir)).filter(n => n.startsWith('.unpack-'))).toEqual([]);
  });
  it('an archive without tokens.txt is not moved in', async () => {
    await expect(fetchModels(dataDir, [fake], { fetch: async () => new Response(arch, { status: 200 }), extract: extractWith(['encoder.int8.onnx']), out: () => {} })).rejects.toThrow(/tokens.txt/);
    expect(fs.existsSync(path.join(modelsDir(dataDir), PARAKEET_DIR))).toBe(false);
    expect(fs.readdirSync(modelsDir(dataDir)).filter(n => n.startsWith('.unpack-'))).toEqual([]);
  });
});

describe('npm when it is not next to this Node (npmOnPath)', () => {
  const has = (...ps: string[]) => (p: string) => ps.map(x => x.replace(/\\/g, '/')).includes(p.replace(/\\/g, '/'));
  it('a PATH folder with npm\'s own JS file (fnm, nvm): that file, run with this Node', () => {
    const r = npmOnPath({ PATH: 'C:/x;C:/fnm/node-versions/v22/installation' }, 'win32', has('C:/fnm/node-versions/v22/installation/node_modules/npm/bin/npm-cli.js'));
    expect(r).toEqual({ js: expect.stringMatching(/fnm.*npm-cli\.js$/) });
  });
  it('POSIX layout: <prefix>/bin on PATH, npm in <prefix>/lib', () => {
    const r = npmOnPath({ PATH: '/usr/bin:/home/u/.fnm/v22/bin' }, 'linux', has('/home/u/.fnm/v22/lib/node_modules/npm/bin/npm-cli.js'));
    expect(r).toEqual({ js: expect.stringMatching(/\.fnm.*npm-cli\.js$/) });
  });
  it('Volta\'s npm.exe shim on Windows is run as it is; an npm.cmd alone is not used', () => {
    expect(npmOnPath({ PATH: 'C:/Volta' }, 'win32', has('C:/Volta/npm.exe'))).toEqual({ exe: expect.stringMatching(/Volta.npm\.exe$/) });
    expect(npmOnPath({ PATH: 'C:/Volta' }, 'win32', has('C:/Volta/npm.cmd'))).toBeNull();
  });
  it('nothing found: null', () => expect(npmOnPath({ PATH: '/a:/b' }, 'linux', () => false)).toBeNull());
});

describe('unpackFailure: a missing bzip2 is said in words', () => {
  it('tar that cannot find bzip2 (Linux): install bzip2, the archive is kept', () => {
    const m = unpackFailure('model.tar.bz2', '/h/model.tar.bz2', 'Command failed: tar -xjf\ntar (child): bzip2: Cannot exec: No such file or directory', 'linux');
    expect(m).toMatch(/needs the bzip2 program/);
    expect(m).toMatch(/apt install bzip2/);
    expect(m).toMatch(/archive is kept: \/h\/model\.tar\.bz2/);
  });
  it('any other failure keeps the tar message', () => {
    expect(unpackFailure('m.tar.bz2', '/a', 'Command failed: tar\nunexpected EOF', 'linux')).toMatch(/with tar \(Command failed: tar\)/);
    expect(unpackFailure('m.tar.bz2', '/a', 'bzip2 something', 'win32')).toMatch(/with tar/);
  });
});

describe('the speech model catalog', () => {
  const put = (dir: string, files: string[]) => { const d = path.join(modelsDir(dataDir), dir); fs.mkdirSync(d, { recursive: true }); for (const n of files) fs.writeFileSync(path.join(d, n), 'x'); return d; };
  it('is ranked most accurate first and pinned: the 0.6B v3, then the 110M with its published size, hash and URL', () => {
    expect(SPEECH_MODELS.map(m => m.id)).toEqual(['parakeet-0.6b', 'parakeet-110m']);
    expect(SPEECH_MODELS[0].asset).toBe(PARAKEET);
    expect(PARAKEET_110M).toMatchObject({
      name: 'sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2', size: 108035095,
      sha256: 'f628312e9fdf8686374cb01a69425c41732529d540860311f16f37cbc32cfe9b',
      url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2',
    });
    expect(SPEECH_MODELS.map(m => m.hint)).toEqual(['25 languages, most accurate', 'English only, smaller, faster']);
    for (const m of SPEECH_MODELS) { expect(m.hint.length).toBeLessThanOrEqual(30); expect(m.id).toMatch(/^[a-z0-9._-]+$/); }
  });
  it('finds the files of an installed model by pattern, preferring int8', () => {
    put(PARAKEET_110M.dir, ['encoder.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt', 'README.md']);
    const p = speechPaths(dataDir, 'parakeet-110m')!;
    expect(path.basename(p.encoder)).toBe('encoder.int8.onnx');
    expect(path.basename(p.decoder)).toBe('decoder.int8.onnx');
    expect(path.basename(p.tokens)).toBe('tokens.txt');
    expect(speechPaths(dataDir, 'parakeet-0.6b')).toBeNull();
    expect(speechPaths(dataDir, 'nope')).toBeNull();
  });
  it('the 0.6B resolves to the files modelPaths names', () => {
    plantModels();
    expect(speechPaths(dataDir, 'parakeet-0.6b')).toEqual(modelPaths(dataDir));
  });
  it('a folder missing one of the four files is not installed', () => {
    put(PARAKEET_110M.dir, ['encoder.int8.onnx', 'decoder.int8.onnx', 'tokens.txt']);
    expect(installedSpeech(dataDir)).toEqual([]);
  });
  it('lists what is installed most accurate first; with any one in place nothing is missing, with none the 0.6B is', () => {
    expect(missingModels(dataDir)).toEqual([PARAKEET]);
    put(PARAKEET_110M.dir, ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']);
    expect(installedSpeech(dataDir)).toEqual(['parakeet-110m']);
    expect(missingModels(dataDir)).toEqual([]);
    plantModels();
    expect(installedSpeech(dataDir)).toEqual(['parakeet-0.6b', 'parakeet-110m']);
  });
  it('installAsset: a folder that has another name than expected is used when it is the only one; progress is reported', async () => {
    const arch = Buffer.from('fake 110m');
    const asset: ModelAsset = { ...PARAKEET_110M, size: arch.length, sha256: createHash('sha256').update(arch).digest('hex') };
    const progress: number[] = [];
    await installAsset(dataDir, asset, {
      fetch: async () => new Response(arch, { status: 200 }), onProgress: (d, t) => progress.push(Math.round((d / t) * 100)),
      extract: async (_a, into) => { const d = path.join(into, 'some-other-name'); fs.mkdirSync(d); for (const n of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) fs.writeFileSync(path.join(d, n), 'x'); },
    });
    expect(progress.at(-1)).toBe(100);
    expect(installedSpeech(dataDir)).toEqual(['parakeet-110m']);
  });
  it('installAsset: a second request for an asset already downloading joins it (one fetch, one .part file), with its own progress', async () => {
    const arch = Buffer.from('fake 110m');
    const asset: ModelAsset = { ...PARAKEET_110M, size: arch.length, sha256: createHash('sha256').update(arch).digest('hex') };
    let fetches = 0; let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const fetch = async () => { fetches++; await gate; return new Response(arch, { status: 200 }); };
    const extract = async (_a: string, into: string) => { const d = path.join(into, asset.dir); fs.mkdirSync(d); for (const n of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) fs.writeFileSync(path.join(d, n), 'x'); };
    const first: number[] = []; const second: number[] = [];
    const a = installAsset(dataDir, asset, { fetch, extract, onProgress: (d, t) => first.push(Math.round((d / t) * 100)) });
    const b = installAsset(dataDir, asset, { fetch, extract, onProgress: (d, t) => second.push(Math.round((d / t) * 100)) });
    release();
    await Promise.all([a, b]);
    expect(fetches).toBe(1);
    expect(first.at(-1)).toBe(100);
    expect(second.at(-1)).toBe(100);
    expect(installedSpeech(dataDir)).toEqual(['parakeet-110m']);
    // once it is done a new request starts afresh
    fs.rmSync(path.join(modelsDir(dataDir), asset.dir), { recursive: true, force: true });
    await installAsset(dataDir, asset, { fetch, extract });
    expect(fetches).toBe(2);
  });
  it('installAsset: a wrong hash installs nothing', async () => {
    const asset: ModelAsset = { ...PARAKEET_110M, size: 4, sha256: 'a'.repeat(64) };
    await expect(installAsset(dataDir, asset, { fetch: async () => new Response(Buffer.from('abcd'), { status: 200 }), extract: async () => { throw new Error('not reached'); } })).rejects.toThrow(/SHA-256/);
    expect(installedSpeech(dataDir)).toEqual([]);
  });
});

describe('the language the faster model needs', () => {
  it.each(['en', 'en-US', 'en-GB', 'EN-us', 'en_AU'])('%s is English', l => expect(isEnglishLocale(l)).toBe(true));
  it.each(['de-DE', 'fr', 'es-ES', 'ja-JP', 'enx', 'fil-PH', ''])('%s is not', l => expect(isEnglishLocale(l)).toBe(false));
});
