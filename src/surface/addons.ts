/**
 * Optional developer add-ons, downloaded on demand and only after asking:
 *   clawdcursor-agent   `clawdcursor task` (a test agent with clawdcursor as its only tool), `clawdcursor logs` and `clawdcursor realtime`
 *   clawdcursor-doctor  `clawdcursor doctor --setup` (sets that test agent up)
 * They live in ~/.clawdcursor/addons (npm install --prefix there) and must be the same version as core: a different
 * one is offered as an update the same way. Nothing is downloaded without a yes (or --yes); with no terminal to ask in,
 * the exact install command is printed and the command fails.
 *
 * For development, CLAWDCURSOR_ADDONS_DIR names a directory that holds the packages themselves (this repo's packages/,
 * built): they are loaded from there and nothing is installed.
 */
import { getProcessStartTime } from './pidfile';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { DATA_DIR, getPackageRoot } from '../paths';
import { VERSION } from '../version';
import { hasConsent } from './onboarding';

export const AGENT_ADDON = 'clawdcursor-agent';
export const DOCTOR_ADDON = 'clawdcursor-doctor';

/** What core hands an add-on. */
export interface CoreContext { coreVersion: string; coreEntry: string; node: string; dataDir: string; startTimeOf?(pid: number): number | null; macKeyWatcher?(): Promise<string | null> }

interface TaskResult { exitCode: number }
interface AgentAddon {
  runTask(opts: { task: string; with?: string; model?: string; granular?: boolean }, ctx: CoreContext): Promise<TaskResult>;
  runLogs(opts: Record<string, unknown>, ctx: CoreContext): Promise<number>;
  runHotkey(arg: string | undefined, ctx: CoreContext): Promise<number>;
  runVoice(opts: { agent?: string; model?: string; hotkey?: string; saveAudio?: string; yes?: boolean; instant?: boolean; announced?: boolean }, ctx: CoreContext): Promise<{ exitCode: number }>;
}
interface DoctorAddon {
  runSetup(ctx: CoreContext & { agent: AgentAddon; hasConsent(): boolean }): Promise<number>;
  runRealtimeSetup(ctx: CoreContext & { agent: AgentAddon }): Promise<number>;
}

export function installDir(dataDir: string = DATA_DIR): string {
  return path.join(dataDir, 'addons');
}

/** Where `pkg` is loaded from: the dev directory when CLAWDCURSOR_ADDONS_DIR is set, else the install directory. */
export function addonPath(pkg: string, env: NodeJS.ProcessEnv = process.env, dataDir: string = DATA_DIR): string {
  return env.CLAWDCURSOR_ADDONS_DIR ? path.join(path.resolve(env.CLAWDCURSOR_ADDONS_DIR), pkg) : path.join(installDir(dataDir), 'node_modules', pkg);
}

/** The installed version of `pkg`, or null when it is not there (or has not been built, in the dev directory). */
export function addonVersion(pkg: string, env: NodeJS.ProcessEnv = process.env, dataDir: string = DATA_DIR): string | null {
  const dir = addonPath(pkg, env, dataDir);
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string; main?: string };
    if (pj.name !== pkg || typeof pj.version !== 'string') return null;
    return fs.existsSync(path.join(dir, pj.main ?? 'index.js')) ? pj.version : null;
  } catch { return null; }
}

/**
 * The add-on directory for this copy of core. A source checkout (a git clone, built) loads the add-ons built beside it,
 * never npm's: between releases npm's add-on has the same version number but older code. An npm install has no .git.
 */
export function addonEnv(env: NodeJS.ProcessEnv = process.env, root: string = getPackageRoot()): NodeJS.ProcessEnv {
  if (env.CLAWDCURSOR_ADDONS_DIR || !fs.existsSync(path.join(root, '.git'))) return env;
  const dir = path.join(root, 'packages');
  return fs.existsSync(path.join(dir, AGENT_ADDON, 'package.json')) ? { ...env, CLAWDCURSOR_ADDONS_DIR: dir } : env;
}

/** The npm command that installs the add-ons at core's version (printed as typed; run without a shell). */
export function installArgs(pkgs: string[], version: string, dataDir: string = DATA_DIR): string[] {
  return ['install', '--prefix', installDir(dataDir), '--no-audit', '--no-fund', '--save-exact', ...pkgs.map(p => `${p}@${version}`)];
}
export function installCommandText(pkgs: string[], version: string, dataDir: string = DATA_DIR): string {
  return `npm ${installArgs(pkgs, version, dataDir).map(a => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' ')}`;
}

/** npm's own CLI script next to this Node (Windows: node_modules\npm; elsewhere ../lib/node_modules/npm), run with this Node. */
export function npmCli(node: string = process.execPath, platform: string = process.platform): string | null {
  const dir = path.dirname(node);
  const candidates = platform === 'win32'
    ? [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  return candidates.find(c => fs.existsSync(c)) ?? null;
}

export interface AddonDeps {
  isTTY: boolean;
  ask(question: string): Promise<boolean>;
  /** Run npm with these arguments; resolves with its exit code. */
  npm(args: string[]): Promise<number>;
  out(line: string): void;
  env: NodeJS.ProcessEnv;
  dataDir: string;
}

function askYesNo(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, a => { rl.close(); resolve(/^y(es)?$/i.test(a.trim())); }));
}

function runNpm(args: string[]): Promise<number> {
  const cli = npmCli();
  return new Promise(resolve => {
    // npm is a .cmd launcher on Windows, which cannot be started without a shell: its own JS file is run with this Node.
    const child = cli ? spawn(process.execPath, [cli, ...args], { stdio: 'inherit', shell: false })
      : process.platform === 'win32' ? null : spawn('npm', args, { stdio: 'inherit', shell: false });
    if (!child) return resolve(127);
    child.once('error', () => resolve(127));
    child.once('close', code => resolve(code ?? 1));
  });
}

export const DEFAULT_DEPS: AddonDeps = {
  isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
  ask: askYesNo,
  npm: runNpm,
  out: line => process.stdout.write(`${line}\n`),
  env: addonEnv(),
  dataDir: DATA_DIR,
};

/**
 * Make sure `pkgs` are installed at `version`. `what` names the command that needs them. `preApproved`: the person
 * already said yes to a question that named the download (doctor's offer), or passed --yes.
 * Resolves 'ready', or an exit code to fail with.
 */
export async function ensureAddons(pkgs: string[], what: string, o: { version?: string; preApproved?: boolean; deps?: Partial<AddonDeps> } = {}): Promise<'ready' | number> {
  const d: AddonDeps = { ...DEFAULT_DEPS, ...o.deps };
  const version = o.version ?? VERSION;
  const have = pkgs.map(p => ({ pkg: p, v: addonVersion(p, d.env, d.dataDir) }));
  const need = have.filter(h => h.v !== version);
  if (!need.length) return 'ready';

  if (d.env.CLAWDCURSOR_ADDONS_DIR) {
    for (const h of need) {
      d.out(h.v === null
        ? `${what} needs ${h.pkg}, which is not built at ${addonPath(h.pkg, d.env, d.dataDir)}: run \`npm run build:addons\` in the clawdcursor repo.`
        : `${h.pkg} ${h.v} at ${addonPath(h.pkg, d.env, d.dataDir)} does not match clawdcursor ${version}: they must be the same version.`);
    }
    return 1;
  }

  const cmd = installCommandText(need.map(h => h.pkg), version, d.dataDir);
  for (const h of need) {
    d.out(h.v === null
      ? `${what} needs the ${h.pkg} add-on, which is not installed.`
      : `${h.pkg} ${h.v} is installed, but clawdcursor is ${version}: the add-on must be the same version.`);
  }
  d.out(`It is downloaded from npm: ${need.map(h => `${h.pkg}@${version}`).join(' and ')}, into ${installDir(d.dataDir)}.`);
  if (!o.preApproved) {
    if (!d.isTTY) {
      d.out(`Nothing was downloaded. Install it with:\n  ${cmd}\nor pass --yes.`);
      return 1;
    }
    if (!(await d.ask(`${need.some(h => h.v !== null) ? 'Update' : 'Download and install'} it now? [y/N] `))) {
      d.out(`Nothing was downloaded. To install it later:\n  ${cmd}`);
      return 1;
    }
  }
  d.out(`> ${cmd}`);
  const code = await d.npm(installArgs(need.map(h => h.pkg), version, d.dataDir));
  if (code !== 0) {
    d.out(`npm install failed (exit code ${code}). Run it yourself:\n  ${cmd}`);
    return 1;
  }
  const still = need.filter(h => addonVersion(h.pkg, d.env, d.dataDir) !== version);
  if (still.length) {
    d.out(`npm finished, but ${still.map(h => h.pkg).join(', ')} ${version} is not in ${installDir(d.dataDir)}.`);
    return 1;
  }
  return 'ready';
}

/**
 * The add-on, checked for the function `what` calls: a copy with the right version number but other code (a hand-made
 * install, an unreleased build) gets a clear message instead of a crash. Null when it lacks that function.
 */
export function load<T extends object>(pkg: string, fn: keyof T & string, what: string, d: Pick<AddonDeps, 'env' | 'dataDir' | 'out'> = DEFAULT_DEPS): T | null {
  const dir = addonPath(pkg, d.env, d.dataDir);
  // A path computed at run time: the CLI bundle (scripts/bundle-cli.mjs) leaves this require alone.
  const mod = require(dir) as T;
  if (typeof mod[fn] === 'function') return mod;
  d.out(`The ${pkg} add-on at ${dir} is a different build of ${VERSION} and has no ${fn}, which ${what} needs.`);
  d.out(d.env.CLAWDCURSOR_ADDONS_DIR
    ? 'Run `npm run build:addons` in the clawdcursor repo, then try again.'
    : `Delete ${installDir(d.dataDir)} and try again: the matching add-on is installed.`);
  return null;
}

export function coreContext(): CoreContext {
  return { coreVersion: VERSION, coreEntry: path.join(getPackageRoot(), 'dist', 'surface', 'cli.js'), node: process.execPath, dataDir: DATA_DIR, startTimeOf: pid => getProcessStartTime(pid), macKeyWatcher: process.platform === 'darwin' ? async () => (await import('../platform/mac-keywatch')).macKeyWatcherPath() : undefined };
}

const CONSENT_FIRST = 'clawdcursor needs your one-time consent before an agent can drive the desktop: run `clawdcursor consent`, then try again.';

/** `clawdcursor task "<task>"` */
export async function runTaskCommand(task: string, opts: { with?: string; model?: string; granular?: boolean; yes?: boolean }): Promise<number> {
  if (!hasConsent()) { DEFAULT_DEPS.out(CONSENT_FIRST); return 1; }
  const ready = await ensureAddons([AGENT_ADDON], '`clawdcursor task`', { preApproved: opts.yes });
  if (ready !== 'ready') return ready;
  const agent = load<AgentAddon>(AGENT_ADDON, 'runTask', '`clawdcursor task`');
  if (!agent) return 1;
  const r = await agent.runTask({ task, with: opts.with, model: opts.model, granular: opts.granular }, coreContext());
  return r.exitCode;
}

/** `clawdcursor logs` */
export async function runLogsCommand(opts: { follow?: boolean; session?: string; tool?: string; errors?: boolean; since?: string; run?: string; yes?: boolean }): Promise<number> {
  const ready = await ensureAddons([AGENT_ADDON], '`clawdcursor logs`', { preApproved: opts.yes });
  if (ready !== 'ready') return ready;
  const agent = load<AgentAddon>(AGENT_ADDON, 'runLogs', '`clawdcursor logs`');
  return agent ? agent.runLogs(opts, coreContext()) : 1;
}

/**
 * The add-on for `clawdcursor realtime`. In a terminal, the person who started realtime wants it: what it needs is installed with no
 * question, as if --yes was passed (each step prints what it fetches, and Ctrl+C cancels). With no terminal and no --yes, nothing is
 * downloaded and the command to run is printed. Only realtime: task, logs, hotkey and doctor still ask.
 */
export async function ensureVoiceAddon(opts: { yes?: boolean }, deps: Partial<AddonDeps> = {}): Promise<{ ready: 'ready' | number; yes: boolean; announced: boolean }> {
  const d: AddonDeps = { ...DEFAULT_DEPS, ...deps };
  const yes = opts.yes === true || d.isTTY;
  const need = addonVersion(AGENT_ADDON, d.env, d.dataDir) !== VERSION && !d.env.CLAWDCURSOR_ADDONS_DIR;
  const announced = yes && need;
  if (announced) d.out('Setting up realtime (Ctrl+C cancels).');
  const ready = await ensureAddons([AGENT_ADDON], '`clawdcursor realtime`', { preApproved: yes, deps });
  return { ready, yes, announced };
}

/**
 * Why this machine cannot run realtime, or null. The same rule and message as the add-on's own check (clawdcursor-agent
 * voice/setup.ts unsupportedReason), made here so it is said before anything is downloaded.
 */
export function voiceUnsupportedReason(platform: string = process.platform, arch: string = process.arch): string | null {
  const ok = (platform === 'win32' && (arch === 'x64' || arch === 'arm64')) || (platform === 'darwin' && arch === 'arm64') || (platform === 'linux' && (arch === 'x64' || arch === 'arm64'));
  return ok ? null : `\`clawdcursor realtime\` has no microphone build for ${platform}-${arch} (supported: Windows x64/arm64, macOS Apple silicon, Linux x64/arm64).`;
}

/** `clawdcursor realtime`: push-to-talk, transcribed offline, handed to the person's own agent CLI. The add-on installs its own speech packages and models. */
export async function runVoiceCommand(opts: { agent?: string; model?: string; hotkey?: string; saveAudio?: string; yes?: boolean; instant?: boolean }, deps: Partial<AddonDeps> & { platform?: string; arch?: string } = {}): Promise<number> {
  const unsupported = voiceUnsupportedReason(deps.platform, deps.arch);
  if (unsupported) { (deps.out ?? DEFAULT_DEPS.out)(unsupported); return 1; }
  if (!hasConsent()) { DEFAULT_DEPS.out(CONSENT_FIRST); return 1; }
  const a = await ensureVoiceAddon(opts);
  if (a.ready !== 'ready') return a.ready;
  const agent = load<AgentAddon>(AGENT_ADDON, 'runVoice', '`clawdcursor realtime`');
  if (!agent) return 1;
  const r = await agent.runVoice({ ...opts, yes: a.yes, announced: a.announced }, coreContext());
  return r.exitCode;
}

/** `clawdcursor hotkey`: choose the keys held to talk (realtime.json). Needs the add-on, not consent: it touches nothing on the desktop. */
export async function runHotkeyCommand(arg: string | undefined, opts: { yes?: boolean } = {}): Promise<number> {
  const ready = await ensureAddons([AGENT_ADDON], '`clawdcursor hotkey`', { preApproved: opts.yes });
  if (ready !== 'ready') return ready;
  const agent = load<AgentAddon>(AGENT_ADDON, 'runHotkey', '`clawdcursor hotkey`');
  return agent ? agent.runHotkey(arg, coreContext()) : 1;
}

/**
 * Doctor's setup step. `direct` (doctor --setup): straight to setup. Otherwise (after the diagnostics) offers only in a
 * terminal: the test agent while it is not set up; and, when it is set up or declined, the realtime agent and model step
 * (doctor is where the model is changed). A yes to an offer covers the download it names.
 */
export async function doctorSetupStep(direct: boolean, deps: Partial<AddonDeps> = {}): Promise<number> {
  const d: AddonDeps = { ...DEFAULT_DEPS, ...deps };
  const pkgs = [DOCTOR_ADDON, AGENT_ADDON];
  const missing = pkgs.filter(p => addonVersion(p, d.env, d.dataDir) !== VERSION);
  const download = missing.length && !d.env.CLAWDCURSOR_ADDONS_DIR
    ? ` It downloads ${missing.map(p => `${p}@${VERSION}`).join(' and ')} from npm into ${installDir(d.dataDir)}.` : '';
  let preApproved = false;
  let realtimeOnly = false;
  if (!direct) {
    if (!d.isTTY) return 0;
    if (fs.existsSync(path.join(d.dataDir, 'agent.json'))) {
      d.out('🧪 Test agent (clawdcursor task): set up. Change it with `clawdcursor doctor --setup`.');
      realtimeOnly = true;
    } else if (await d.ask(`🧪 Set up the test agent (clawdcursor task)?${download} [y/N] `)) preApproved = true;
    else realtimeOnly = true;
    if (realtimeOnly) {
      // The add-ons are already here: the step shows the current choice and asks "Change it?" itself. Otherwise one question names the download.
      if (missing.length) {
        if (!(await d.ask(`🎙️ Choose the realtime agent and model (clawdcursor realtime)?${download} [y/N] `))) return 0;
        preApproved = true;
      }
    }
  }
  const ready = await ensureAddons(pkgs, '`clawdcursor doctor --setup`', { preApproved, deps: d });
  if (ready !== 'ready') return ready;
  if (!d.isTTY) { d.out('Setup asks a few questions: run `clawdcursor doctor --setup` in a terminal.'); return 1; }
  const doctor = load<DoctorAddon>(DOCTOR_ADDON, realtimeOnly ? 'runRealtimeSetup' : 'runSetup', '`clawdcursor doctor --setup`', d);
  const agent = load<AgentAddon>(AGENT_ADDON, 'runTask', '`clawdcursor doctor --setup`', d);
  if (!doctor || !agent) return 1;
  return realtimeOnly ? doctor.runRealtimeSetup({ ...coreContext(), agent }) : doctor.runSetup({ ...coreContext(), agent, hasConsent });
}
