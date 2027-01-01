#!/usr/bin/env node

/**
 * 🐾 Clawd Cursor — desktop control for AI agents
 *
 * Your AI controls your desktop natively.
 */

// Node.js v25+ on macOS: undici's fetch() can crash with EINVAL on setTypeOfService.
// The throw happens asynchronously inside libuv's socket machinery, so it CANNOT
// be try/caught at a call site — a process-level handler is the only intercept
// point. #114 scopes it as tightly as a global handler allows:
//   - the swallow matches ONE exact signature (code+syscall) AND only on darwin,
//     the only platform where the kernel no-op occurs;
//   - every other uncaught exception crashes with FULL provenance (name,
//     message, stack) and a non-zero exit — same observable semantics as
//     Node's default handler, plus our prefix for log correlation.
process.on('uncaughtException', (err: NodeJS.ErrnoException) => {
  if (process.platform === 'darwin' && err?.code === 'EINVAL' && err?.syscall === 'setTypeOfService') {
    // Known-benign: Node v25+ tries to set the IP QoS/TOS socket option via
    // undici's fetch(); macOS doesn't support it. The request continues — this
    // is purely a kernel-level no-op. Debug-level so it stays observable.
    console.debug('[clawdcursor] uncaughtException swallowed (known-benign): setTypeOfService EINVAL on macOS/Node v25+');
    return;
  }
  // Stack frames only, home path stripped: an error's name and message can carry window titles and field contents,
  // and the MCP host keeps stderr.
  let frames = '';
  let cls = 'unknown';
  try { const sl = require('./session-log'); frames = sl.safeStack(err?.stack); cls = sl.errorClass(err); } catch { /* none */ }
  console.error(`Uncaught exception (${cls}${err?.code ? `, ${err.code}` : ''}):\n${frames}`);
  try {
    const { logger } = require('../core/observability/logger');
    logger.error('crash', { name: cls, ...(err?.code ? { code: err.code } : {}), stack: frames });
  } catch { /* stderr above has it */ }
  // The crash report (telemetry.ts) is kept for the next start: a broken process exits now, it does not wait on the network.
  try { require('../core/observability/telemetry').spoolBeforeExit(); } catch { /* never block the exit */ }
  process.exit(1);
});

process.on('unhandledRejection', (reason: any) => {
  try {
    const { logger } = require('../core/observability/logger');
    // Code and stack frames only, home path stripped (same rule as `crash`): the message can carry user content.
    const code = reason instanceof Error ? (reason as NodeJS.ErrnoException).code : undefined;
    const sl = require('./session-log');
    const frames = sl.safeStack(reason instanceof Error ? reason.stack : undefined);
    const cls = sl.errorClass(reason);
    logger.error('unhandledRejection', { name: cls, ...(code ? { code } : {}), stack: frames });
    console.error(`unhandledRejection (${cls}${code ? `, ${code}` : ''}):\n${frames}`);
  } catch {
    // Logger itself failed — say that much, still without the message.
    console.error('unhandledRejection (logger unavailable)');
  }
  // Exit, as Node's default does, so the bug surfaces; the crash report is kept for the next start.
  try { require('../core/observability/telemetry').spoolBeforeExit(); } catch { /* never block the exit */ }
  process.exit(1);
});

import './quiet-warnings';   // first: before any dependency can emit DEP0040
import { guardStdio } from './stdio-guard';
import { Command } from 'commander';
import { VERSION } from '../version';
import { authHeaders } from './auth';
import pc from 'picocolors';
import { migrateFromLegacyDir } from '../paths';
import { stopHostApp } from '../platform/native-helper';
import { stopControl, giveControlBack } from '../core/control';
import { foreignOverlayState } from '../core/overlay-state';

// A closed stdout or stderr (the host is gone, a pipe to `head`) ends the process quietly, never as an uncaught EPIPE.
guardStdio();

migrateFromLegacyDir();

// ── Emoji gate (shared utility) ──────────────────────────────────────────────
import { e } from './format';

// ── Single-instance pidfile lock ─────────────────────────────────────────────
import { daemonPortForClient, sweepAllLocks, DAEMON_LOCK } from './pidfile';
import { userArgs, parsePort, withDefaultCommand } from './argv';
import { setTelemetryEnabled, offReason, telemetryStatusText, STATE_FILE as TELEMETRY_FILE } from '../core/observability/telemetry';

const program = new Command();

// Flags that went with the built-in agent (2.0): the failure stays, with one line saying why. (`task` is back as the
// test-agent add-on, below.)
const REMOVED_IN_2 = /unknown option '--(provider|model|text-model|vision-model|base-url|api-key|no-save|reset)'/;
program.configureOutput({
  outputError: (str, write) => {
    write(str);
    if (REMOVED_IN_2.test(str)) write('removed in 2.0: clawdcursor no longer runs a model; your agent drives the tools\n');
  },
});

async function isClawdInstance(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
    const data = await res.json() as any;
    return data.status === 'ok' && typeof data.version === 'string';
  } catch {
    return false;
  }
}

program
  .name('clawdcursor')
  .description('🐾 Desktop control for AI agents: an MCP tool layer your agent drives')
  .version(VERSION)
  .addHelpText('before', [
    'Start here:',
    '  clawdcursor                 talk to your computer: hold a key, speak, release (realtime)',
    '  clawdcursor doctor          check, connect the realtime agent (sign in) and change its model',
    '  clawdcursor hotkey          choose the keys you hold to talk',
    '  clawdcursor agent           run, with a live log of every action',
    '  clawdcursor task "<task>"   test an agent',
    '',
  ].join('\n'));

// ── The daemon: `clawdcursor agent` serves MCP over HTTP (serve.ts). It runs no model and needs no key; the connecting
// agent (Claude Code, Codex, Cursor, ...) drives the tools. `start` and `serve` are deprecated aliases. `--no-llm` is still
// accepted as a no-op so existing scripts keep working.
interface AgentModeOpts {
  port?: string;
  accept?: boolean;
  /** Commander `--no-vision` → false. */
  vision?: boolean;
  skipConsent?: boolean;
  compact?: boolean;
  granular?: boolean;
  /** Commander `--no-banner` → false. Undefined = banner enabled (default). */
  banner?: boolean;
}

/** A `--port` flag: undefined when not given; anything but an integer in 1..65535 exits with "Invalid port number". */
function portFlag(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const port = parsePort(raw);
  if (port === null) {
    console.error('Invalid port number');
    process.exit(1);
  }
  return port;
}

/** The port `stop` / `resume` talk to — never read from config (see daemonPortForClient). */
function clientPort(raw: string | undefined): number {
  return daemonPortForClient(portFlag(raw));
}

async function runAgentMode(opts: AgentModeOpts): Promise<void> {
  const port = portFlag(opts.port);
  const { serveMcp, pickCompact } = await import('./serve');
  await serveMcp({ transport: 'http', compact: pickCompact(opts), banner: opts.banner !== false, port,
    vision: opts.vision, accept: opts.accept, skipConsent: opts.skipConsent });
}

program
  .command('agent')
  .description('Start the clawdcursor daemon (MCP over HTTP; your own agent drives the tools)')
  .option('--port <port>', 'API server port (default: server.port in config, else 3847)')
  .option('--debug', 'No effect (kept so existing scripts keep working)')
  .option('--accept', 'Accept desktop control consent non-interactively and start')
  .option('--no-vision', 'High-security mode: no screenshot goes to any model — MCP clients work blind (also CLAWD_DISABLE_VISION=1)')
  .option('--no-llm', 'No effect (kept so existing scripts keep working): the daemon never runs a model')
  .option('--skip-consent', 'Skip consent prompt (requires NODE_ENV=development)')
  .option('--compact', 'Serve the 6 compound tools (computer/accessibility/window/system/browser/batch) over HTTP /mcp. The default; kept so existing scripts keep working')
  .option('--granular', '[deprecated] Serve the granular surface, where every action is its own tool, instead (also CLAWD_MCP_GRANULAR=1)')
  .option('--no-banner', 'Disable the on-screen "desktop control in progress" banner (also CLAWD_NO_BANNER=1)')
  .action(async (opts) => {
    await runAgentMode(opts);
  });

program
  .command('start')
  .description('[deprecated — use `clawdcursor agent`] Start the Clawd Cursor agent')
  .option('--port <port>', 'API server port (default: server.port in config, else 3847)')
  .option('--debug', 'No effect (kept so existing scripts keep working)')
  .option('--accept', 'Accept desktop control consent non-interactively and start')
  .option('--no-vision', 'High-security mode: no screenshot goes to any model — MCP clients work blind (also CLAWD_DISABLE_VISION=1)')
  .option('--no-llm', 'No effect (kept so existing scripts keep working): the daemon never runs a model')
  .option('--compact', 'Serve the 6 compound tools over HTTP /mcp. The default; kept so existing scripts keep working')
  .option('--granular', '[deprecated] Serve the granular surface instead (also CLAWD_MCP_GRANULAR=1)')
  .option('--no-banner', 'Disable the on-screen "desktop control in progress" banner (also CLAWD_NO_BANNER=1)')
  .action(async (opts) => {
    console.warn(`${e('⚠', '[WARN]')} \`clawdcursor start\` is deprecated; use \`clawdcursor agent\`.`);
    await runAgentMode(opts);
  });

program
  .command('doctor')
  .description('🩺 Diagnose setup (version, consent, screen capture, accessibility, permissions), then connect the realtime agent and choose its model. Driving clawdcursor over MCP needs no doctor: consent + (macOS) `grant` is the whole setup.')
  .option('--setup', 'Go straight to setting up the test agent behind `clawdcursor task` (an add-on: downloaded after asking)')
  .action(async (opts: { setup?: boolean }) => {
    if (!opts.setup) {
      const { runDoctor } = await import('./doctor');
      await runDoctor();
    }
    const { doctorSetupStep } = await import('./addons');
    const code = await doctorSetupStep(opts.setup === true);
    // Exit when done: the accessibility bridge doctor started keeps node alive, and "All systems go!" never returned
    // to the prompt (2.0.0 too).
    process.exit(code);
  });

// ── Developer add-ons: a test agent and a log viewer, downloaded on first use after asking (addons.ts) ──

program
  .command('task')
  .description('🧪 Test clawdcursor as the only tool an agent has: your Claude Code or Codex (your subscription, no API key) does <task> with clawdcursor and ends with PASS or FAIL (exit 0 / 1). Add-on: downloaded on first use, after asking')
  .argument('<task...>', 'What to do on the desktop, in plain words')
  .option('--with <runner>', 'claude | codex | anthropic | openai-compatible (default: the one `doctor --setup` picked, else the installed and signed-in CLI, claude first)')
  .option('--model <model>', 'Model for the runner (default: its own default, or the one `doctor --setup` picked)')
  .option('--granular', 'Give the agent the granular tools (one per action) instead of the six compact ones')
  .option('--yes', 'Download the add-on without asking (CI)')
  .action(async (words: string[], opts: { with?: string; model?: string; granular?: boolean; yes?: boolean }) => {
    const { runTaskCommand } = await import('./addons');
    process.exit(await runTaskCommand(words.join(' '), opts));
  });

program
  .command('realtime')
  .description('🎙️  Realtime mode, push-to-talk: hold a hotkey, speak, release. Transcribed offline on this computer (no cloud, no key) and handed to your Claude Code or Codex, which does it with clawdcursor; the on-screen pill shows the work. Add-on: installed on first use in a terminal, with its speech model (a download of about 488 MB)')
  .option('--agent <agent>', 'claude | codex (default: Claude Code when installed, else Codex)')
  .option('--model <model>', 'Model for this run (Claude: sonnet, opus, haiku or a full name; Codex: its model name). The saved choice is set in `clawdcursor doctor`')
  .option('--hotkey <keys>', 'Hold-to-talk keys, modifiers held together or with a key, e.g. Ctrl+Win (default; macOS: Ctrl+Cmd, Linux: Ctrl+Super), Ctrl+Alt+Space or Ctrl+Shift+F9')
  .option('--save-audio <dir>', 'Debugging only: also write each recording to this folder as a WAV (by default no audio is saved)')
  .option('--no-instant', 'Send every request to the agent: no instant commands (open, close, scroll, back, type ... run directly with no model)')
  .option('--yes', 'Download the add-on, speech packages and model without asking')
  .action(async (opts: { agent?: string; model?: string; hotkey?: string; saveAudio?: string; yes?: boolean; instant?: boolean }) => {
    // Install to talking is two commands (npm i -g clawdcursor, clawdcursor): a first start in a terminal asks the
    // one-time consent here. With no terminal, realtime prints how to give it.
    // An unsupported machine hears so before the consent question and before anything is downloaded.
    const { voiceUnsupportedReason } = await import('./addons');
    const unsupported = voiceUnsupportedReason();
    if (unsupported) { console.log(unsupported); process.exit(1); return; }
    const { hasConsent, runOnboarding } = await import('./onboarding');
    if (!hasConsent() && process.stdin.isTTY && process.stdout.isTTY) {
      if (!(await runOnboarding('realtime'))) { process.exit(1); return; }
      await autoRegisterSkill();
    }
    const { runVoiceCommand } = await import('./addons');
    process.exit(await runVoiceCommand(opts));
  });

program
  .command('hotkey [keys]')
  .description('⌨️  Choose the keys you hold to talk in realtime (default Ctrl+Win). Saved; `clawdcursor realtime --hotkey` overrides it for one run')
  .option('--yes', 'Download the add-on without asking')
  .action(async (keys: string | undefined, opts: { yes?: boolean }) => {
    const { runHotkeyCommand } = await import('./addons');
    process.exit(await runHotkeyCommand(keys, opts));
  });

program
  .command('logs')
  .description('📜 Show the logs readably: tool calls with outcome, code and step timings; stop, pause, refusals, server start and exit. Add-on: downloaded on first use, after asking')
  .option('-f, --follow', 'Keep printing new events as they are written')
  .option('--session <id>', 'One MCP session: its id (session-…) or "last"')
  .option('--tool <name>', 'Only this tool (computer), tool.action (computer.click) or action (click)')
  .option('--errors', 'Only failed calls, refusals and warnings')
  .option('--since <duration>', 'Only the last 30s / 10m / 2h / 1d')
  .option('--run <id>', 'A `clawdcursor task` run ("last" for the newest), joined with its clawdcursor session')
  .option('--yes', 'Download the add-on without asking (CI)')
  .action(async (opts: { follow?: boolean; session?: string; tool?: string; errors?: boolean; since?: string; run?: string; yes?: boolean }) => {
    const { runLogsCommand } = await import('./addons');
    process.exit(await runLogsCommand(opts));   // with --follow it runs until Ctrl-C
  });

program
  .command('status')
  .description('📊 Check readiness status (consent, permissions)')
  .action(async () => {
    const { printStatusReport } = await import('./readiness');
    // Where `stop` / `resume` look for the daemon, and the same probe: /health answers, nothing is started.
    const port = clientPort(undefined);
    await printStatusReport({ port, running: await isClawdInstance(port) });
  });

program
  .command('versions')
  .description('📦 List every copy of clawdcursor on this machine (global install, Claude Desktop extension, Claude Code plugin) and flag old ones')
  .action(async () => {
    const { versionsLines } = await import('./installed-copies');
    for (const line of await versionsLines()) console.log(`  ${line}`);
  });

program
  .command('update')
  .description('⬆️  Update the global npm install to the latest version, then list the other copies (Desktop extension, Claude Code plugin) that need their own update')
  .action(async () => {
    const { runUpdate } = await import('./update');
    await runUpdate();
  });

program
  .command('grant')
  .description('🔐 Request macOS permissions (triggers system permission dialogs)')
  .action(async () => {
    if (process.platform !== 'darwin') {
      console.log('Permission grants are only needed on macOS.');
      return;
    }
    const { requestPermissions, nativeBuildHint } = await import('../platform/native-helper');
    console.log('🔐 Requesting macOS permissions...');
    console.log('   System dialogs may appear — please allow access.\n');
    try {
      const perms = await requestPermissions();
      console.log(`   Accessibility:    ${perms.accessibility ? '✅ Granted' : '❌ Denied'}`);
      console.log(`   Screen Recording: ${perms.screenRecording ? '✅ Granted' : '❌ Denied'}`);
      if (perms.accessibility && perms.screenRecording) {
        console.log('\n🎉 All permissions granted — ready for desktop control!');
      } else {
        console.log('\n⚠️  Some permissions still missing. Grant them in System Settings, then run this again.');
      }
    } catch (err) {
      console.error(`❌ Failed to request permissions: ${err}`);
      console.error(`   ${nativeBuildHint()}`);
    }
    // Build the accessibility helper now rather than at the first call. Never fails grant: it is built on first use otherwise.
    const { prebuildMacAxHelper } = await import('../platform/mac-ax');
    const helper = await prebuildMacAxHelper();
    if (helper !== 'unavailable') console.log(`   Accessibility helper: ${helper === 'built' ? 'built' : 'ready'}`);
  });

program
  .command('stop')
  .description('Stop every running Clawd Cursor instance; agents stay stopped until `clawdcursor resume`')
  .option('--port <port>', 'API server port (default: the running daemon\'s port, else 3847)')
  .action(async (opts) => {
    const port = clientPort(opts.port);
    // Every clawdcursor process — stdio MCP servers too, which have no port or pidfile to reach — stops acting now, and a
    // server the host starts again stays stopped until the user gives control back (control.ts, #294).
    stopControl('cli');
    console.log(`${e('🛑', '[STOP]')} Agents can't act until you run \`clawdcursor resume\`, click Resume when one asks, or start \`clawdcursor agent\`.`);
    const isClawd = await isClawdInstance(port);
    if (!isClawd) {
      console.log(`${e('🐾', '>')} No running instance found on port ` + port);
      if (process.platform === 'darwin') {
        await stopHostApp();
      }
      return;
    }

    const url = `http://127.0.0.1:${port}/stop`;
    try {
      const res = await fetch(url, { method: 'POST', headers: authHeaders(), signal: AbortSignal.timeout(5000) });
      const data = await res.json() as any;
      if (data.stopped) {
        console.log(`${e('🐾', '>')} Clawd Cursor stopped`);
      } else {
        console.error('Unexpected response:', JSON.stringify(data));
      }
    } catch {
      // fetch may fail because server died mid-response — that's actually success
    }

    let serverStopped = false;
    for (let i = 0; i < 6; i++) {
      await new Promise(r => setTimeout(r, 500));
      try {
        await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      } catch {
        // Connection refused = dead = success
        console.log(`${e('✅', '[OK]')} Server confirmed stopped`);
        serverStopped = true;
        break;
      }
    }
    if (!serverStopped) {
      console.log(`${e('⚠️', '[WARN]')}  Graceful stop did not complete — stopping the daemon its lock file names...`);
    }

    // `/stop` reaches only the daemon on `port`, not a process that crashed without releasing its pidfile. User-reported
    // symptom: "Outlook keeps opening" — a stale serve process was still receiving MCP traffic after the user thought
    // they'd stopped. Only a holder its lock proves is signalled: a stale lock may name a pid the OS gave another app.
    const swept = await sweepAllLocks();
    for (const r of swept) {
      if (r.outcome === 'stopped') {
        console.log(`${e('🐾', '>')} Stopped ${r.mode} instance (pid ${r.pid})`);
      } else if (r.outcome === 'failed') {
        // Could not kill — the process may be owned by a different user.
        console.warn(`${e('⚠', '[WARN]')} Could not stop ${r.mode} pid ${r.pid}`);
      } else {
        console.log(`${e('🧹', '>')} Removed a stale ${r.mode} lock file (its process is gone or is no longer clawdcursor; nothing was signalled)`);
      }
    }
    if (!serverStopped && !swept.some(r => r.mode === DAEMON_LOCK && r.outcome === 'stopped')) {
      console.error(`${e('❌', '[ERR]')} Port ${port} still answers, but no lock file proves which process that is — nothing was killed. Stop it yourself (Task Manager / kill) or free the port.`);
    }
    const sweptCount = swept.filter(r => r.outcome === 'stopped').length;
    if (sweptCount > 0) {
      console.log(`${e('✅', '[OK]')} Swept ${sweptCount} additional clawdcursor instance${sweptCount === 1 ? '' : 's'}`);
    }

    if (process.platform === 'darwin') {
      await stopHostApp();
    }
  });

program
  .command('resume')
  .description('Continue a task the daemon paused for you (same as the on-screen Resume), or --end it; a stdio MCP server\'s pause is answered on its card. After a stop or a hold (the pill\'s Pause), gives control back.')
  .option('--end', 'End the paused task')
  .option('--port <port>', 'API server port (default: the running daemon\'s port, else 3847)')
  .action(async (opts) => {
    const port = clientPort(opts.port);
    const answer = opts.end ? 'end' : 'resume';
    // A stop and a hold (the pill's Pause, or a takeover the user kept working through) both end here, whichever is set.
    const gaveBack = !opts.end && giveControlBack('cli');
    if (gaveBack) {
      console.log(`${e('▶', '>')} control given back: clawdcursor may act again`);
    }
    if (!(await isClawdInstance(port))) {
      if (gaveBack) return;
      // Only the daemon's pause is answered from here: a stdio MCP server's has no port to reach, and is left alone. Say so
      // rather than "no running instance" (the Mac run, 2026-11-16: a stdio server's pause ended as this printed that, and it
      // looked as if this command had ended it; nothing here can).
      const other = foreignOverlayState();
      if (other.paused) {
        console.log(`${e('🐾', '>')} No daemon on port ${port}, so nothing was answered. The pause on screen is clawdcursor process ` +
          `${other.pausedBy ?? '?'}'s, which this command cannot reach (an MCP server over stdio has no port): answer it on the card, Resume or End task.`);
      } else {
        console.log(`${e('🐾', '>')} No running instance found on port ${port}`);
      }
      process.exitCode = 1;
      return;
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/resume`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer }),
        signal: AbortSignal.timeout(5000),
      });
      const data = await res.json() as { outcome?: string; was?: string; error?: string };
      if (res.ok) {
        console.log(`${e('▶', '>')} ${data.outcome}${data.was ? `: ${data.was}` : ''}`);
      } else if (gaveBack) {
        // Nothing was paused: giving control back was the whole job.
      } else {
        console.error(`${e('❌', '[ERR]')} ${data.error ?? res.statusText}`);
        process.exitCode = 1;
      }
    } catch (err) {
      console.error(`${e('❌', '[ERR]')} ${(err as Error).message}`);
      process.exitCode = 1;
    }
  });

program
  .command('uninstall')
  .description('Remove all Clawd Cursor config, data, and skill registrations')
  .action(async () => {
    const { runUninstall } = await import('./uninstall');
    await runUninstall();
  });

// ── MCP Mode (for Claude Code, Cursor, Windsurf, Zed, etc.) ──

program
  .command('mcp')
  .description('Run as MCP tool server over stdio (for Claude Code, Cursor, Windsurf, Zed)')
  .option('--compact', 'Serve the 6 compound tools. The default; kept so existing configs keep working')
  .option('--granular', '[deprecated] Serve the granular surface, where every action is its own tool, instead (also CLAWD_MCP_GRANULAR=1)')
  .option('--no-banner', 'Disable the on-screen "desktop control in progress" banner (also CLAWD_NO_BANNER=1)')
  .action(async (opts: { compact?: boolean; granular?: boolean; banner?: boolean }) => {
    const { serveMcp, pickCompact } = await import('./serve');
    await serveMcp({ transport: 'stdio', compact: pickCompact(opts), banner: opts.banner !== false });
  });

program
  .command('serve')
  .description('[deprecated — use `clawdcursor agent`] Start the tool server only')
  .option('--port <port>', 'HTTP server port (default: server.port in config, else 3847)')
  .option('--skip-consent', 'Skip consent prompt (requires NODE_ENV=development)')
  .action(async (opts) => {
    console.warn(`${e('⚠', '[WARN]')} \`clawdcursor serve\` is deprecated; use \`clawdcursor agent\`.`);
    await runAgentMode(opts);
  });

program
  .command('report')
  .description('Report the last session (or agent task) to the clawdcursor team. Shows a preview first; no typed text, clipboard or screenshots.')
  .option('--log <path>', 'Path to a specific task log file')
  .option('--note <text>', 'Add a note describing what went wrong')
  .option('--save-only', 'Save report locally without sending')
  .action(async (opts) => {
    const { interactiveReport, buildReport, buildLatestReport, saveReportLocally, submitReport, issueUrl } = await import('./report');

    if (!process.stdin.isTTY) {
      // Non-interactive (e.g. an agent ran this): report on the newest MCP
      // session or task log; if the server is unreachable, print a prefilled
      // GitHub issue link the user opens, reviews and submits.
      const report = opts.log ? buildReport(opts.log, opts.note) : buildLatestReport(opts.note);
      if (opts.saveOnly) {
        const p = saveReportLocally(report);
        console.log(`Report saved: ${p}`);
      } else {
        const result = await submitReport(report);
        if (result.success) {
          console.log(`Report sent. ID: ${result.reportId}`);
        } else {
          const p = saveReportLocally(report);
          console.log(`Report server unreachable (${result.error}). Saved locally: ${p}`);
          console.log(`Send it as a GitHub issue (review, then submit):\n${issueUrl(report)}`);
        }
      }
      return;
    }

    await interactiveReport();
  });

// ── Consent management ──────────────────────────────────────────────────────
program
  .command('consent')
  .description('Manage desktop control consent (required before MCP/REST use)')
  .option('--accept', 'Accept consent non-interactively (CI/scripted environments)')
  .option('--revoke', 'Remove stored consent')
  .option('--status', 'Show current consent status')
  .action(async (opts) => {
    const { hasConsent, writeConsentFile, revokeConsent, runOnboarding } = await import('./onboarding');

    if (opts.status) {
      if (hasConsent()) {
        console.log(`${e('✅', '[OK]')}  Consent: accepted — clawdcursor is authorized to control this desktop.`);
      } else {
        console.log(`${e('❌', '[ERR]')}  Consent: not given — run \`clawdcursor consent\` to authorize.`);
      }
      return;
    }

    if (opts.revoke) {
      revokeConsent();
      console.log('  Consent revoked. clawdcursor will require re-authorization before next use.');
      return;
    }

    if (opts.accept) {
      writeConsentFile();
      console.log('  Consent accepted. clawdcursor can now control your desktop.');
      await autoRegisterSkill();
      printPostConsentNextSteps();
      return;
    }

    const accepted = await runOnboarding('consent');
    if (accepted) {
      await autoRegisterSkill();
      printPostConsentNextSteps();
    } else {
      process.exit(1);
    }
  });

// Anonymous bug reports (core/observability/telemetry.ts): on by default, off on request.
program
  .command('optout')
  .description('Turn off anonymous error reports (see `clawdcursor telemetry` for what they contain)')
  .action(() => {
    if (!setTelemetryEnabled(false)) { console.error(`${e('❌', '[ERR]')} Could not write ${TELEMETRY_FILE}`); process.exitCode = 1; return; }
    console.log('Anonymous error reports: off. Turn them back on with `clawdcursor optin`.');
  });

program
  .command('optin')
  .description('Turn anonymous error reports back on')
  .action(() => {
    if (!setTelemetryEnabled(true)) { console.error(`${e('❌', '[ERR]')} Could not write ${TELEMETRY_FILE}`); process.exitCode = 1; return; }
    const off = offReason();
    console.log(off ? `Anonymous error reports: on in the settings, but still off here because of ${off}.` : 'Anonymous error reports: on. Thank you.');
  });

program
  .command('telemetry')
  .description('Show whether anonymous error reports are on, and exactly which fields they send')
  .action(() => {
    console.log(telemetryStatusText());
  });

/** The "what to do next" panel shown after consent. */
function printPostConsentNextSteps(): void {
  console.log('');
  console.log(`  ${pc.bold('Use clawdcursor from your own agent (Claude Code, Codex, Cursor, ...):')}`);
  console.log('');
  console.log(`       Register ${pc.cyan('clawdcursor mcp --compact')} with Claude Code, Cursor, Windsurf, Zed, etc.`);
  console.log(`       No daemon, no API key: your editor spawns clawdcursor on demand.`);
  console.log(`       Or start the HTTP MCP server yourself: ${pc.cyan('clawdcursor agent')} (on :3847).`);
  console.log('');
}

/** Register the skill into every detected agent framework (best-effort). Runs on
 *  consent so MCP-direct users get clawdcursor's skill without needing `doctor`
 *  — the skill carries the "how to use me sustainably" knowledge the bare MCP
 *  tools don't (fallback positioning, the el_NN UI map). */
async function autoRegisterSkill(): Promise<void> {
  try {
    const { registerSkills } = await import('./skill-register');
    const { registered, results } = registerSkills();
    if (registered > 0) {
      const hosts = results
        .filter(r => r.ok && r.name.endsWith(' skill'))
        .map(r => r.name.replace(/ skill$/, ''))
        .join(', ');
      console.log(`  ${e('🧩', '[OK]')}  Registered clawdcursor as a skill in: ${hosts}`);
    }
  } catch { /* best-effort — never block consent */ }
}

program
  .command('register-skill')
  .description('(Re)register clawdcursor as a skill in your AI agents (Claude Code, OpenClaw, Codex, Cursor)')
  .action(async () => {
    const { registerSkills } = await import('./skill-register');
    const { registered, results } = registerSkills();
    for (const r of results) {
      console.log(`  ${r.ok ? e('✅', '[OK]') : e('❌', '[ERR]')}  ${r.name}: ${r.detail}`);
    }
    console.log('');
    if (registered > 0) {
      console.log(`  ${e('🐾', '>')} Registered into ${registered} agent skill registr${registered === 1 ? 'y' : 'ies'}. Restart the agent to pick it up.`);
    } else {
      console.log(`  ${e('ℹ️', '[i]')}  No agent framework detected (Claude Code, OpenClaw, Codex, Cursor). clawdcursor still works via MCP.`);
    }
  });

// Explicit user args: commander's Electron auto-detection misreads argv in a
// packaged Electron host (Claude Desktop's extension runtime) — see argv.ts.
program.parse(withDefaultCommand(userArgs(process.argv, __filename), process.stdin.isTTY === true && process.stdout.isTTY === true), { from: 'user' });
