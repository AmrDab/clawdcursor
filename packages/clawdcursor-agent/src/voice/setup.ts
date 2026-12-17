/**
 * First-run setup of `clawdcursor realtime`: the three native packages and the speech model. Each is downloaded only
 * after the person says yes (or passes --yes); with no terminal to ask in, what would be downloaded and the exact command
 * are printed and nothing is fetched. The native packages are not dependencies of this add-on (they would weigh on
 * `clawdcursor task` for everyone): they go into ~/.clawdcursor/voice/deps, pinned to an exact version, with install
 * scripts off (all three ship prebuilt binaries).
 */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { KWS, KWS_DISK_MB, PARAKEET, PARAKEET_DISK_MB, fetchModels, mb, missingModels, modelsDir, voiceDir, type FetchModelsDeps } from './models';

/** Exact versions (npm view, 2026-12-15). Changing one is a review: these run with the person's microphone and keyboard. */
export const VOICE_PACKAGES = { 'sherpa-onnx-node': '2.0.4', decibri: '5.8.0', 'uiohook-napi': '1.5.5' } as const;

export interface SetupDeps {
  isTTY: boolean;
  ask(question: string): Promise<boolean>;
  /** Run npm with these arguments; resolves with its exit code. */
  npm(args: string[]): Promise<number>;
  out(line: string): void;
  dataDir: string;
  platform: string;
  arch: string;
  fetch?: FetchModelsDeps['fetch'];
  extract?: FetchModelsDeps['extract'];
}

export function depsDir(dataDir: string): string { return path.join(voiceDir(dataDir), 'deps'); }

/**
 * The microphone package (decibri) ships prebuilt binaries for win32 x64/arm64, macOS arm64 and linux x64/arm64, not
 * macOS Intel; the speech engine and the keyboard hook cover more. Returns why this machine cannot run voice, or null.
 */
export function unsupportedReason(platform: string, arch: string): string | null {
  const ok = (platform === 'win32' && (arch === 'x64' || arch === 'arm64')) || (platform === 'darwin' && arch === 'arm64') || (platform === 'linux' && (arch === 'x64' || arch === 'arm64'));
  return ok ? null : `\`clawdcursor realtime\` has no microphone build for ${platform}-${arch} (supported: Windows x64/arm64, macOS Apple silicon, Linux x64/arm64).`;
}

function installedVersion(dataDir: string, pkg: string): string | null {
  try { return (JSON.parse(fs.readFileSync(path.join(depsDir(dataDir), 'node_modules', pkg, 'package.json'), 'utf8')) as { version?: string }).version ?? null; } catch { return null; }
}

export function missingPackages(dataDir: string): string[] {
  return Object.entries(VOICE_PACKAGES).filter(([p, v]) => installedVersion(dataDir, p) !== v).map(([p, v]) => `${p}@${v}`);
}

/** The shipped package.json + package-lock.json (every dependency and platform package, with integrity hashes). */
export const LOCK_DIR = path.join(__dirname, '..', '..', 'voice-deps');

/** npm ci reads the lockfile, so every transitive package is the one that was reviewed, and npm checks each integrity hash. */
export function installArgs(dataDir: string): string[] {
  return ['ci', '--prefix', depsDir(dataDir), '--ignore-scripts', '--no-audit', '--no-fund'];
}
const quote = (a: string) => (/[\s"]/.test(a) ? `"${a}"` : a);
/** What to type by hand: copy the two files, then npm ci. */
export function installCommandText(dataDir: string): string {
  const target = depsDir(dataDir);
  const copy = process.platform === 'win32'
    ? `copy ${quote(path.join(LOCK_DIR, 'package*.json'))} ${quote(target)}`
    : `cp ${quote(path.join(LOCK_DIR, 'package.json'))} ${quote(path.join(LOCK_DIR, 'package-lock.json'))} ${quote(target)}`;
  return `${copy}\n  npm ${installArgs(dataDir).map(quote).join(' ')}`;
}
function copyLockfiles(dataDir: string): void {
  fs.mkdirSync(depsDir(dataDir), { recursive: true });
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(LOCK_DIR, f), path.join(depsDir(dataDir), f));
}

/** The speech engine, microphone and keyboard hook are installed, or this says why not (and 1 is the exit code). */
export async function ensureVoicePackages(d: SetupDeps, preApproved: boolean): Promise<'ready' | number> {
  const missing = missingPackages(d.dataDir);
  if (!missing.length) return 'ready';
  const cmd = installCommandText(d.dataDir);
  d.out(`\`clawdcursor realtime\` needs these npm packages (speech engine, microphone, keyboard hook; prebuilt, Apache-2.0 / MIT):`);
  d.out(`  ${missing.join('\n  ')}`);
  d.out(`They are installed from npm into ${depsDir(d.dataDir)} from a lockfile shipped with clawdcursor (every sub-package pinned and hash-checked, install scripts off).`);
  if (!preApproved) {
    if (!d.isTTY) { d.out(`Nothing was downloaded. Install them with:\n  ${cmd}\nor run \`clawdcursor realtime --yes\`.`); return 1; }
    if (!(await d.ask('Download and install them now? [y/N] '))) { d.out(`Nothing was downloaded. To install them later:\n  ${cmd}`); return 1; }
  }
  copyLockfiles(d.dataDir);
  d.out(`> npm ${installArgs(d.dataDir).join(' ')}`);
  const code = await d.npm(installArgs(d.dataDir));
  if (code !== 0) { d.out(`npm install failed (exit code ${code}). Run it yourself:\n  ${cmd}`); return 1; }
  const still = missingPackages(d.dataDir);
  if (still.length) { d.out(`npm finished, but ${still.join(', ')} is not in ${depsDir(d.dataDir)}.`); return 1; }
  return 'ready';
}

/** The speech models are in place, or this says why not. A partial download from an earlier run is resumed. */
export async function ensureVoiceModels(d: SetupDeps, preApproved: boolean): Promise<'ready' | number> {
  const missing = missingModels(d.dataDir);
  if (!missing.length) return 'ready';
  const download = missing.reduce((n, a) => n + a.size, 0);
  const disk = `, about ${(missing.includes(PARAKEET) ? PARAKEET_DISK_MB : 0) + (missing.includes(KWS) ? KWS_DISK_MB : 0)} MB on disk`;
  const names = [missing.includes(PARAKEET) ? 'NVIDIA Parakeet TDT 0.6b v3 (speech to text, offline, 25 languages)' : '', missing.includes(KWS) ? 'a small wake-word model for "hey realtime" (sherpa-onnx keyword spotter, offline)' : ''].filter(Boolean);
  d.out(`\`clawdcursor realtime\` needs its speech ${names.length > 1 ? 'models' : 'model'}: ${names.join(' and ')}.`);
  d.out(`It downloads ${mb(download)}${disk} from github.com/k2-fsa/sherpa-onnx into ${modelsDir(d.dataDir)}. Audio is never sent anywhere: the model runs on this computer.`);
  if (!preApproved) {
    if (!d.isTTY) { d.out('Nothing was downloaded. Run `clawdcursor realtime` in a terminal to be asked, or pass --yes.'); return 1; }
    if (!(await d.ask(`Download ${mb(download)} now? [y/N] `))) { d.out('Nothing was downloaded.'); return 1; }
  }
  try {
    await fetchModels(d.dataDir, missing, { fetch: d.fetch, extract: d.extract, out: d.out });
  } catch (e) {
    d.out(`${(e as Error).message}`);
    return 1;
  }
  return missingModels(d.dataDir).length ? (d.out('The models are still incomplete.'), 1) : 'ready';
}

// ── the real thing behind SetupDeps ──

export function npmCli(node: string = process.execPath, platform: string = process.platform): string | null {
  const dir = path.dirname(node);
  const candidates = platform === 'win32'
    ? [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  return candidates.find(c => fs.existsSync(c)) ?? null;
}

/**
 * npm when it is not next to this Node (a version manager: fnm and nvm keep it beside a Node that is not the one on PATH, Volta
 * answers to a shim): the folders on PATH, in order. A folder with npm's own JS file is run with this Node; one with an npm.exe
 * (Volta's shim) is run as it is. An npm.cmd cannot be started without a shell, so it is not used.
 */
export function npmOnPath(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, exists: (p: string) => boolean = fs.existsSync): { js: string } | { exe: string } | null {
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of (env.PATH ?? env.Path ?? '').split(sep).filter(Boolean)) {
    const js = [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find(exists);
    if (js) return { js };
    if (platform === 'win32' && exists(path.join(dir, 'npm.exe'))) return { exe: path.join(dir, 'npm.exe') };
  }
  return null;
}

function runNpm(args: string[]): Promise<number> {
  const cli = npmCli();
  const found = cli ? null : npmOnPath();
  return new Promise(resolve => {
    // npm is a .cmd launcher on Windows, which cannot be started without a shell: its own JS file is run with this Node.
    const child = cli ? spawn(process.execPath, [cli, ...args], { stdio: 'inherit', shell: false })
      : found && 'js' in found ? spawn(process.execPath, [found.js, ...args], { stdio: 'inherit', shell: false })
      : found ? spawn(found.exe, args, { stdio: 'inherit', shell: false })
      : process.platform === 'win32' ? null : spawn('npm', args, { stdio: 'inherit', shell: false });
    if (!child) return resolve(127);
    child.once('error', () => resolve(127));
    child.once('close', code => resolve(code ?? 1));
  });
}

function askYesNo(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, a => { rl.close(); resolve(/^y(es)?$/i.test(a.trim())); }));
}

export function defaultSetupDeps(dataDir: string): SetupDeps {
  return {
    isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
    ask: askYesNo, npm: runNpm, out: l => process.stdout.write(`${l}\n`), dataDir, platform: process.platform, arch: process.arch,
  };
}

