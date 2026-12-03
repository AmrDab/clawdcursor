'use strict';
// Starts the clawdcursor MCP server for the Claude Code plugin. When the pinned version is already on disk (a global
// install or the npx cache) the CLI loads in THIS process, so no npx / cmd.exe / sh wrapper stays alive above it.
// Otherwise it runs `npx -y clawdcursor@<pin> ...` as before. stdout is the MCP channel: this file never writes to it.
const fs = require('fs');
const path = require('path');
const os = require('os');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function roots(env, win, execPath) {
  const out = [];
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const bin = path.join(dir, win ? 'clawdcursor.cmd' : 'clawdcursor');
    if (!fs.existsSync(bin)) continue;
    if (win) out.push(path.join(dir, 'node_modules', 'clawdcursor'));
    else { try { out.push(path.resolve(fs.realpathSync(bin), '..', '..', '..')); } catch { /* dangling link */ } }
    break;
  }
  if (win && env.APPDATA) out.push(path.join(env.APPDATA, 'npm', 'node_modules', 'clawdcursor'));
  out.push(path.join(path.dirname(execPath), '..', 'lib', 'node_modules', 'clawdcursor'));
  out.push(path.join(path.dirname(execPath), 'node_modules', 'clawdcursor'));
  const cache = env.npm_config_cache || (win ? path.join(env.LOCALAPPDATA || '', 'npm-cache') : path.join(os.homedir(), '.npm'));
  try {
    for (const d of fs.readdirSync(path.join(cache, '_npx'))) out.push(path.join(cache, '_npx', d, 'node_modules', 'clawdcursor'));
  } catch { /* no npx cache */ }
  return out;
}

/** The cli.js of an installed clawdcursor whose version is exactly `version`, or null. */
function resolveCli(version, env = process.env, platform = process.platform, execPath = process.execPath) {
  for (const root of roots(env, platform === 'win32', execPath)) {
    const pkg = readJson(path.join(root, 'package.json'));
    const bin = pkg && pkg.name === 'clawdcursor' && pkg.version === version && pkg.bin && pkg.bin.clawdcursor;
    if (!bin) continue;
    const cli = path.resolve(root, bin);
    if (fs.existsSync(cli)) return cli;
  }
  return null;
}

function main() {
  const [spec, ...rest] = process.argv.slice(2);
  const cli = resolveCli(spec.replace(/^clawdcursor@/, ''));
  if (cli) {
    process.argv = [process.execPath, cli, ...rest];
    require(cli);
    return;
  }
  const win = process.platform === 'win32';
  const args = ['-y', spec, ...rest].map(a => (win && /[\s"&|<>^%()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a));
  const child = require('child_process').spawn('npx', args, { stdio: 'inherit', shell: win });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
  child.on('error', e => { process.stderr.write(`clawdcursor plugin: cannot start npx: ${e.message}\n`); process.exit(1); });
  child.on('exit', (code, sig) => process.exit(code === null ? (sig ? 1 : 0) : code));
}

module.exports = { resolveCli };
if (require.main === module) main();
