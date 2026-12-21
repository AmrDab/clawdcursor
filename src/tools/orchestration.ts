/**
 * Orchestration tools — launch apps, navigate browser, wait.
 */

import { execFile } from 'child_process';
import { WAIT_MIN_S, WAIT_MAX_S } from '../core/stated-limits';
import { quoteScreenText } from '../core/untrusted-screen-content';
import { withGuideHint } from '../core/guides/hint';
import { promisify } from 'util';
import type { ToolDefinition } from './types';
import { agentBrowserConnectOptions } from '../platform/browser-config';
import { resolveAlias, appNameRefusal, startedNoWindowText, notConfirmedText, startMenuNote } from '../platform/app-aliases';
import { sleepUnlessStopped, stoppedText } from '../core/control';
import { agentWaiting } from '../platform/pointer-guard';
import { timeWait } from '../core/observability/steps';
import { psOpts, powershellExe, windowsDirExe } from '../platform/ps-spawn';
import * as os from 'os';

const execFileAsync = promisify(execFile);

async function commandExists(cmd: string): Promise<boolean> {
  try {
    await execFileAsync('which', [cmd], { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

export function getOrchestrationTools(): ToolDefinition[] {
  return [
    {
      name: 'open_app',
      description: 'Open an application by NAME (not a path: to open a file or run a program by path use open_file). Uses the cross-OS app alias table + the PlatformAdapter\'s launchApp (UWP-aware on Windows, `open -a` on macOS, executable or .desktop entry on Linux). Says plainly when no window appeared (still loading vs. not started).',
      parameters: {
        name: { type: 'string', description: 'Application name (e.g. "notepad", "calc", "mspaint", "Outlook", "Chrome")', required: true },
      },
      category: 'orchestration',
      safetyTier: 1,
      handler: async ({ name }, ctx) => {
        await ctx.ensureInitialized();
        const rawName = String(name ?? '');
        if (!rawName) {
          return { text: 'open_app: `name` is required', isError: true };
        }
        const notAName = appNameRefusal(rawName);
        if (notAName) return { text: `open_app: ${notAName}`, isError: true };

        // Resolve through the canonical alias table so "Notepad" / "notepad" /
        // "Calculator" / "calc" all map to the right launch hints. `Start-Process
        // <name>` alone fails for UWP apps (Calculator, Win11 Notepad) and is
        // case-sensitive on PowerShell's Start-Process arg.
        const alias = resolveAlias(rawName);

        if (ctx.platform && typeof ctx.platform.launchApp === 'function') {
          let launchName = rawName;
          if (alias) {
            if (process.platform === 'darwin') {
              launchName = alias.macOSAppName ?? rawName;
            } else if (process.platform === 'win32') {
              launchName = alias.executable ?? rawName;
            } else {
              launchName = alias.executable?.replace(/\.exe$/i, '') ?? rawName;
            }
          }
          try {
            const res = await ctx.platform.launchApp(launchName, {
              nameOnly: !alias,   // a name we do not know: only an installed app is started (never a URI, a file or a search hit)
              alwaysNewInstance: alias?.alwaysNewInstance,
              uwpAppId: alias?.uwpAppId,
              processNames: alias?.processNames,   // whose windows are this app's (identity, not title text)
              searchTerm: alias?.searchTerm
                ?? (process.platform === 'darwin' ? alias?.macOSAppName : undefined),
            });
            ctx.a11y.invalidateCache();
            const via = startMenuNote(res ?? {});
            const probe = { names: [rawName, ...(alias?.processNames ?? [])], title: res?.title };
            if (res?.title) return { text: withGuideHint(`Opened "${rawName}" (pid=${res.pid}, window=${quoteScreenText(res.title)})${via}`, probe) };
            // Running but no window yet: a slow app still loading (Outlook, IDEs).
            // Not an error — an error invites a second launch.
            if (res?.pid) {
              return { text: withGuideHint(startedNoWindowText(`"${rawName}"`, res) + via, probe) };
            }
            // No process and no window is not a launch: say so instead of "Launched".
            return { text: notConfirmedText(`"${rawName}"`, rawName) + via, isError: true };
          } catch (err: any) {
            return { text: `Failed to launch "${rawName}": ${err?.message ?? err}`, isError: true };
          }
        }

        // No PlatformAdapter (should be unreachable): start the app directly.
        try {
          if (process.platform === 'win32') {
            const exe = alias?.executable ?? rawName;
            const uwpId = alias?.uwpAppId;
            if (uwpId) {
              await execFileAsync(windowsDirExe('explorer.exe'), [`shell:AppsFolder\\${uwpId}`], { timeout: 10000, cwd: os.homedir() });
            } else {
              // `exe` is a caller-supplied app name: it arrives as $env:, never as script source (platform/ps-input.ts).
              await execFileAsync(powershellExe(), ['-NoProfile', '-Command', 'Start-Process -FilePath $env:CLAWD_PS_FILE -WorkingDirectory $env:USERPROFILE'],
                psOpts({ timeout: 10000, env: { ...process.env, CLAWD_PS_FILE: exe } }));
            }
          } else if (process.platform === 'darwin') {
            await execFileAsync('open', ['-a', alias?.macOSAppName ?? rawName], { timeout: 10000 });
          } else {
            const linuxName = alias?.executable?.replace(/\.exe$/i, '') ?? rawName;
            if (await commandExists('gtk-launch')) {
              await execFileAsync('gtk-launch', [linuxName], { timeout: 10000 });
            } else if (await commandExists('xdg-open')) {
              await execFileAsync('xdg-open', [linuxName], { timeout: 10000 });
            } else {
              await execFileAsync(linuxName, [], { timeout: 10000 });
            }
          }
          await new Promise(r => setTimeout(r, 2000));
          ctx.a11y.invalidateCache();
          return { text: `Launched: ${rawName}` };
        } catch (err: any) {
          return { text: `Failed to launch "${rawName}": ${err.message}`, isError: true };
        }
      },
    },

    {
      name: 'navigate_browser',
      description: 'Open a URL in the agent\'s CDP browser for DOM interaction — attaches to the browser already on the debug port or launches a dedicated agent-owned instance, then navigates. cdp_page_context / cdp_click / cdp_type work on that page directly. Tier 2 (mutation): triggers network egress to an arbitrary destination + spawns/attaches to a browser process.',
      parameters: {
        url: { type: 'string', description: 'URL to navigate to', required: true },
      },
      category: 'orchestration',
      safetyTier: 1,
      destructive: true,
      handler: async ({ url }, ctx) => {
        await ctx.ensureInitialized();
        // Go through the ONE driver with the SAME attach/launch policy as
        // cdp_connect. Launching a second browser on the user port here (and
        // never telling the driver) left cdp_connect attached to a different
        // instance and cdp_list_tabs blind to this page (1.5.11 live repro).
        // driver.navigate() keeps attached-mode tab discipline: an existing
        // browser gets the agent's own tab, the user's tabs are never driven.
        const ok = await ctx.cdp.ensureConnected(agentBrowserConnectOptions()).catch(() => false);
        if (!ok) return { text: `Navigation failed: could not launch or attach to a CDP browser: ${ctx.cdp.getConnectError?.() || 'no reason given'}.`, isError: true };
        const r = await ctx.cdp.navigate(url);
        if (!r.success) return { text: `Navigation failed: ${r.error}`, isError: true };
        ctx.a11y.invalidateCache();
        const title = r.title ?? await ctx.cdp.getTitle().catch(() => '(loading)');
        const finalUrl = String(r.value ?? url);
        // A redirect or a check page can leave the tab somewhere else without goto failing: say so.
        // Host only, so an http to https upgrade is not reported as a miss.
        let landed = '';
        try {
          if (new URL(finalUrl).hostname !== new URL(url).hostname) landed = ` — landed on ${quoteScreenText(finalUrl)}, not ${quoteScreenText(url)}`;
        } catch { /* not a parseable URL: nothing to compare */ }
        const mode = ctx.cdp.getConnectionMode?.();
        const where = mode === 'attached'
          ? ' — in the agent\'s own tab of the EXISTING browser (likely the user\'s session; their tabs were not touched)'
          : mode === 'dedicated' ? ' — dedicated agent-owned browser' : '';
        return { text: withGuideHint(`Navigated to: ${quoteScreenText(String(title ?? ''))} at ${quoteScreenText(finalUrl)}${landed}${where}. Next: cdp_page_context to see the page, cdp_click / cdp_type to interact.`, { url: finalUrl }) };
      },
    },

    {
      name: 'wait',
      description: 'Wait for a specified duration. Useful after animations or page loads.',
      parameters: {
        seconds: { type: 'number', description: `Duration to wait (${WAIT_MIN_S} to ${WAIT_MAX_S})`, required: true, minimum: WAIT_MIN_S, maximum: WAIT_MAX_S },
      },
      category: 'orchestration',
      safetyTier: 0,
      handler: async ({ seconds }) => {
        // Ends early when the user stops clawdcursor: a wait is exactly when they step in (#294).
        // The pill says "waiting" for its length, not "running in background" (owner, 2026-11-19).
        agentWaiting('waiting');
        let stopped: boolean;
        try { stopped = await timeWait(() => sleepUnlessStopped(seconds * 1000)); } finally { agentWaiting(null); }
        if (stopped) return { text: `wait: ${stoppedText()}`, isError: true };
        return { text: `Waited ${seconds}s` };
      },
    },
  ];
}
