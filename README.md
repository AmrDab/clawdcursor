<h1 align="center">Clawd Cursor</h1>

<p align="center">
  <strong>Gives any AI control over the GUI.</strong><br>
  The fallback execution layer: when there's no API, CLI or file edit for the job, your AI uses the screen through clawdcursor. It picks the fastest way into each app: the page itself in browsers, the accessibility tree in desktop apps, text recognition when there's no tree, and screenshots last. After every action it tells your AI whether it worked.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/AmrDab/clawdcursor?color=a855f7" alt="MIT license"></a>
  <a href="https://github.com/AmrDab/clawdcursor/releases/latest"><img src="https://img.shields.io/github/v/release/AmrDab/clawdcursor?color=22c55e&label=release" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/clawdcursor"><img src="https://img.shields.io/npm/v/clawdcursor?color=cb3837&logo=npm" alt="npm"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-339933?logo=nodedotjs&logoColor=white" alt="Node 20+">
  <img src="https://img.shields.io/badge/platform-win%20%7C%20mac%20%7C%20linux-0ea5e9" alt="Cross-platform">
  <a href="https://glama.ai/mcp/servers/AmrDab/clawdcursor"><img src="https://glama.ai/mcp/servers/AmrDab/clawdcursor/badges/score.svg" alt="clawdcursor MCP server on Glama" height="20"></a>
  <a href="https://github.com/AmrDab/clawdcursor/actions/workflows/cross-platform.yml"><img src="https://img.shields.io/github/actions/workflow/status/AmrDab/clawdcursor/cross-platform.yml?branch=main&label=tests" alt="Tests"></a>
  <a href="https://discord.gg/hW29nrEZ8G"><img src="https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
</p>

<p align="center">
  <a href="#demo">Demo</a> &middot;
  <a href="#what-it-does">What it does</a> &middot;
  <a href="#realtime-talk-to-it">Realtime</a> &middot;
  <a href="#proof">Proof and speed</a> &middot;
  <a href="#how-it-works">How it works</a> &middot;
  <a href="#limits">Limits</a> &middot;
  <a href="#what-protects-you">What protects you</a> &middot;
  <a href="#error-reports">Error reports</a> &middot;
  <a href="#install">Install</a> &middot;
  <a href="CHANGELOG.md">Changelog</a>
</p>

---

## Demo

You talk, and your own agent works the desktop. These are real recordings of [realtime](#realtime-talk-to-it) on Windows 11,
clawdcursor 2.6.1, with Codex as the agent.

### "Open Paint and draw a horse"

<a href="docs/media/realtime-draw.webp"><img src="docs/media/realtime-draw.webp" width="100%" alt="Screen recording: the user says hey realtime, then open Paint and draw a horse. Paint opens, and the agent draws a horse with the mouse."></a>

Paint opens with no model call. The agent plans the strokes, draws them with the mouse and checks the result. Done 62 seconds after the request.

<table>
  <tr>
    <th width="50%">Answer a question by voice</th>
    <th width="50%">Hands-free, and "stop"</th>
  </tr>
  <tr>
    <td><a href="docs/media/realtime-card.webp"><img src="docs/media/realtime-card.webp" width="100%" alt="Screen recording: the user asks for a team lunch in a calendar page. The agent fills in the form, asks on a card which calendar to use, hears the first one, and saves the event."></a></td>
    <td><a href="docs/media/realtime-stop.webp"><img src="docs/media/realtime-stop.webp" width="100%" alt="Screen recording: the user says switch to Chrome, scroll down twice, then open Paint and draw a house. The user says stop, and the drawing stops half done."></a></td>
  </tr>
  <tr>
    <td valign="top">"Add a team lunch for Wednesday at noon, and ask me which calendar to use." It fills in the form, asks on a card, hears "the first one" and saves.</td>
    <td valign="top">"Switch to Chrome", "scroll down", "open Paint and draw a house", then "stop": the drawing stops half done, and realtime keeps listening.</td>
  </tr>
</table>

Click a recording to see it larger. A computer voice says the lines, and waiting time is sped up where the picture says so.

---

## Realtime: talk to it

Run `clawdcursor realtime` in a terminal, tap Ctrl+Win (macOS: Ctrl+Cmd, Linux: Ctrl+Super) or say "hey realtime", and say what
you want done. Your own Claude Code or Codex does it on your desktop through clawdcursor. Speech is turned into text on
your computer, with a one-time download of about 488 MB. Simple commands such as "open Spotify" run with no model call.
It can make mistakes, and it asks on screen before anything it can't undo. Windows, macOS on Apple silicon, Linux (X11).
How to start: [realtime.clawdcursor.com](https://realtime.clawdcursor.com). The full guide: [docs/realtime.md](docs/realtime.md).

---

## What it does

Clawd Cursor is a free, open-source (MIT) MCP server. Your AI (Claude, Codex, Cursor, a local model, any MCP client) connects to it and gets six tools to use a real Windows, macOS or Linux computer: `accessibility`, `system`, `window`, `browser`, `computer` and `batch`.

It sees the parts of an app by name, through the same data screen readers use: "Email field", "Confirm button". Your AI acts on those parts by name: type into Email, press Confirm, choose High. After each change Clawd Cursor reads the result back and reports `confirmed`, `unverified` or `failed`. Text is read exactly.

**Uninterrupted workflow.** When your AI needs you for a step only you can take, such as a sign-in, a 2FA code or a choice, it tells you on screen: the screen glows blue and a card says what it needs. You do that one step, and your AI carries on with the task where it left off, with nothing to redo. If you take the mouse or keyboard mid-task, it waits and then picks up again ([details](#what-protects-you)).

Clawd Cursor is not an AI agent. It has no model and no API key of its own: your AI makes every decision, and Clawd Cursor is not responsible for the actions your AI takes ([details](#what-protects-you)). Use it for the steps that only exist in a GUI. If an API, a command-line tool or a file edit does the job, use that instead.

---

## Proof

Our own benchmarks, each run on one machine. The scope of every result is stated with it. None of it is a general claim.

### Speed and accuracy on macOS (2.2)

macOS, one machine, 2.2, 13 scored tasks per model. The whole run took 10 min 44 s for both models.

| Measure | Claude Sonnet 5.5 | Claude Haiku 5.5 |
|---|---|---|
| Tasks done | 11 of 13 | 13 of 13 |
| Within the call budget | 13 of 13 | 12 of 13 |
| Tool calls | 56 (a scripted reference run made 75) | 86 |
| Screenshots | 4 | 4 |
| False "done" | 0 | 0 |
| Loops | 0 | 0 |
| Cost for the 13 tasks | $0.51 | $0.048 |
| Seconds per task (median) | 18 s (229 s for all 13) | 22 s (321 s for all 13) |
| Actions by name or label / by screen position | 24 / 6 | 29 / 10 |

- The scripted reference run (the "oracle") also needs 4 screenshots: the drawing-canvas tasks have no named parts.
- A task's seconds include starting the agent and the model's own thinking, not only clawdcursor.

### Own-window work on Windows (2.2)

Windows, one machine, 2.2: **14 of 14** on-screen checks passed. The agent took the window you were using **0 times** (0 focus steals, foreground sampled every 50 ms) and made **0 screenshot calls**. Details: [eval/own-window/REPORT-windows.md](eval/own-window/REPORT-windows.md).

### Reading the screen

Windows 11, 4K display, one machine, measured 2026-10-08:

- Text recognition of one window: 55&ndash;85 ms.
- Text recognition of the whole 4K screen: about 0.54 s.

### Waiting for a person

In a sign-up test the agent waited 4 min 43 s for the person to type a password. It made no action meanwhile, and finished on its own about 7 s after they clicked Resume.

### Earlier measurement (2.0)

Our own benchmark: the Codex agent on Windows, 15 tasks.

| Measure | Result |
|---|---|
| Tasks done | 14 of 15 |
| Acted by name | about 100% where the app has an accessibility tree |
| Within the call budget | 12 of 15 |
| Screenshots | 4 in total, all on the two drawing-canvas tasks (the fewest those tasks allow) |
| Loops | 0 |
| False "ok" | 1 found (an action reported as done that was not); fixed after that run |

That run was narrow: one OS, one agent, 15 tasks we built for the test. A release now ships only when the benchmark passes. How it measures: [bench/README.md](bench/README.md).

---

## How it works

Your AI tries these in order and uses the first that works. Your AI makes every decision; Clawd Cursor carries it out and checks it.

1. **The page itself, in Clawd Cursor's own browser window.** `browser navigate` opens Chrome or Edge with its own profile and connects to it through Playwright; your AI then reads and clicks the page from the inside. A page already open in your own browser is read through the accessibility tree.
2. **The accessibility tree, in desktop apps and your own browser.** Apps list their buttons, fields and menus by name for screen readers. Clawd Cursor reads that list and acts on each part by name.
3. **Text recognition (OCR), when there is no tree.** It reads the words on the screen and can click a visible label.
4. **Screenshots, last.** Only when nothing else works, such as on drawing canvases and 3D views.

After every action the result ends with one status line: `confirmed` (it saw the change), `unverified` (nothing could check it), `refused` (a protection stopped it) or `failed` (with a code and the next call to try). Pass `expect` on an action that matters: the call re-reads the screen and reports a `DEVIATION` if the expected state is not there.

```mermaid
flowchart TB
    agent["Your AI (in its host)<br/>plans · chooses tools · checks results"] --> see{"SEE: the fastest way in first"}

    see -- "own browser window" --> page["browser navigate, then read_text<br/>the web page itself, through Playwright"]
    see -- "desktop app or your browser" --> tree["accessibility read_tree · system copy_all_text<br/>element names, positions, exact text"]
    see -- "no tree" --> ocr["system ocr<br/>the words on screen"]
    see -- "last" --> shot["computer screenshot<br/>sends an image to the model"]

    page --> act
    tree --> act
    ocr --> act
    shot --> act

    act["ACT: by name first<br/>invoke · set_value · smart_click · then click x,y"] --> guards
    guards["Always checked<br/>Stop · pause · AI-assistant window · hard key list"] -- ok --> desktop["Real desktop"]
    guards -- refused --> refused["refused, with a reason"]

    desktop --> result["Result line<br/>confirmed · unverified · refused · failed"]
    result --> agent
```

In tool terms:

- **See.** `accessibility read_tree` lists a window's parts by name, `system copy_all_text` gives the exact text of a page or document, and `system ocr` reads the screen when the tree is empty. `computer screenshot` and its variants (`screenshot_region`, `zoom`) come last: they are the only reads that put an image in the model's context. On a page your AI opened with `browser navigate`, `browser read_text` reads the page itself.
- **Act.** `accessibility invoke` clicks a part by name and `set_value` fills a field. If the name is not in the tree, `smart_click` finds the visible label by OCR. `compile_ui`, `find_button` and `find_field` return an `{element_id, snapshot_id}` pair that stays valid when the layout shifts. A click at a screen position is for a target with no name and no visible text.
- **Keys.** The server tells your AI which OS it is on. `mod` means `cmd` on macOS and `ctrl` on Windows and Linux.

### The words, in plain terms

- **MCP** (Model Context Protocol): the standard way to plug tools into an AI app. Clawd Cursor is the tool side; your AI app connects to it.
- **Accessibility tree:** the list of buttons, fields and menus an app gives the system, each with a name. Screen readers for blind people use the same list.
- **Acting by name:** pressing "Send" because it is called Send, not because it sits at a spot on the screen.
- **OCR:** text recognition, reading the words in a picture of the screen. It runs on your computer.
- **Playwright and CDP:** Playwright is a library that controls Chrome and Edge from the inside, over the Chrome DevTools Protocol (CDP), the browser's own debugging connection. Apps built on a browser engine (Electron or WebView2) can be reached the same way; `system detect_webview` finds them.
- **Compact tools:** the six tools your AI sees (the default). With the deprecated `--granular` there are 90 smaller tools, one per action. See [The tools](#the-tools).
- **The pill and the three screen states:** while your AI is working, a pill on screen says what it is doing ("Typing in Edge"). An amber outline around the agent's window means background work, while you keep using the computer. An amber glow on the whole screen means it is using the mouse and keyboard. A blue glow on the whole screen means it needs you for a step. Clicks go through the pill, and it stays out of your AI's screenshots.

---

## Limits

- It depends on apps exposing accessibility info. Most do: web pages, native apps, Office and system dialogs.
- Apps that draw their own screen (drawing canvases, games, CAD viewports) have no named parts. There it needs OCR or screenshots.
- Our benchmark covers Windows (2.0, one agent) and macOS (2.2, two models). Linux is supported but not benchmarked yet.
- It acts with your permissions, and it has no built-in policy engine: see [What protects you](#what-protects-you).

---

## What protects you

Clawd Cursor runs with **your own OS permissions**: anything you can do with a mouse and a keyboard, your AI can do through it.

What is enforced, whatever your AI sends:

- **A Stop button.** Press Stop on the pill (or double-click it), or run `clawdcursor stop`. Every Clawd Cursor process stops, including a call or batch already running, and stays stopped across restarts until you resume.
- **Pause and Resume on the pill** (Windows, macOS). Pause holds every act of the agent, background ones included, until you press Resume. Resume continues without a step in the chat.
- **Three screen states.** An amber outline around the agent's window: it is working in the background, and you keep using the computer. An amber glow on the whole screen: it is using the mouse and keyboard. A blue glow on the whole screen, and no outline: it needs you for a step. The pill says which of the first two it is: "running in background" or "requires foreground".
- **It waits while you use the computer** (Windows, macOS). It never types or moves the mouse while your hands are on it. It waits until you have been idle for 1 s. If you take over mid-action, nothing more is sent, and it carries on by itself once you are idle again: no Resume click needed. Background acts, by name or by window message, do not wait. Linux cannot read idle time, so nothing waits there.
- **The pause card.** For a sign-in or a 2FA code your AI hands that one step to you with `system pause_for_user`: a card on screen says what is needed and can offer choices or a text box, and your AI continues when you click Resume, or as soon as its `done_when` condition shows on screen. While the card is up, no other tool call runs. A choice or a typed reply on the card comes only from you: your AI cannot click its own card or the pill. On the granular surface an agent can also end a pause with `resume_task`; that is reported as unverified, never as your answer.
- **No typing into AI assistant windows.** Input is refused when the window in front is an AI assistant your AI did not focus or open on purpose, or is no longer the window it was working in.
- **Password values are never read.** Password field values are never returned by tree, find or value reads on Windows, macOS and Linux. A screenshot or OCR can still show whatever is visible on screen.
- **A short list of keys that are never sent**, because they lock the machine or end the session. Windows: `Win+L`, `Ctrl+Alt+Del`. macOS: `Ctrl+Cmd+Q`, `Cmd+Shift+Q`, anything with Power or Eject. Linux: `Super+L`, `Ctrl+Alt+Del`, `Ctrl+Alt+Backspace`, `Ctrl+Alt+F1`&ndash;`F12`, SysRq, Power. Every other shortcut is allowed.
- **Local only, with a token.** `clawdcursor agent` binds `127.0.0.1` only and requires the bearer token. `clawdcursor mcp` (stdio) opens no port.
- **Screen text is marked as data.** Page text, OCR, the clipboard, titles and element names reach your AI inside `<untrusted-screen-content>` or quoted, and cannot break out of that wrapping. Whether the model obeys text it reads is the model's and the host's side of prompt-injection defence.
- **One-time consent.** No tool runs until you accept once.

What is not enforced by Clawd Cursor:

- **Clawd Cursor is not an AI agent.** It has no model of its own and does not decide what to do. The model you connect does: your MCP host's model, or your own Claude Code or Codex for `clawdcursor task` and realtime. Clawd Cursor carries out what the model asks and reports what happened, and is not responsible for the actions the model takes. It is provided as is, without warranty, under the [MIT license](LICENSE).
- **There is no built-in policy engine.** Clawd Cursor does not decide which actions your AI may take, and nothing is refused for being "destructive". Your AI and your MCP host's approval prompts decide. (The policy gate of 1.x was removed in 2.0 because a click by coordinates went around it.)
- **Per-action approval is your host's job.** The tools carry `readOnlyHint` / `destructiveHint` annotations for hosts that prompt. Approving a Clawd Cursor tool in a host means approving desktop control with your rights, not one narrow action. On the compact surface all six tools are marked destructive, because each covers many actions; the granular surface has one hint per action.
- **If your host auto-approves tool calls, nothing asks before an irreversible action.** Your AI is instructed to ask on the pause card before sending, deleting, paying or closing unsaved work that you did not ask for, but that is an instruction, not a check. For agents you do not fully trust, or for unattended runs, use a host with approval prompts, or, from 2.1, turn on confirm mode ([#373](https://github.com/AmrDab/clawdcursor/issues/373)): with `CLAWD_CONFIRM=1` in the server's environment (in the Claude Desktop extension, the "Ask before Send / Delete / Pay / Close" setting), a click or key that would send, delete, pay or close waits on the pause card until you click Resume. Its limits are in [SECURITY.md](SECURITY.md).
- **An agent with its own shell** on your machine is not confined by Clawd Cursor at all.

Privacy:

- **No model calls.** Screenshots and screen text go only to the MCP client that asked for them. `clawdcursor report` is opt-in and previews what it sends. For the error reports that start in 2.1, see [Error reports](#error-reports).
- **No screenshots, if you want.** `clawdcursor agent --no-vision`, or `CLAWD_DISABLE_VISION=1` (which also covers stdio), refuses every call that would return an image; your AI works from the accessibility tree and OCR text.
- **Logs.** `~/.clawdcursor/logs/` records which tool ran and whether it worked, not typed text or screen content.
- **Pauses.** A pause times out after 15 minutes (`CLAWD_PAUSE_TIMEOUT_MIN`). `CLAWD_NO_PAUSE=1` turns pausing off for CI and unattended runs.

[SECURITY.md](SECURITY.md) has the threat model, the limits of each guarantee, and how to report a vulnerability privately.

---

## App guides

An app guide lists one app's keyboard shortcuts for your OS, a few workflows and tips. Your AI reads it with `system shortcuts_list` (`context` = the app or site, `query` = only matching shortcuts), and `open_app`, `open_file`, `open_url`, `browser navigate` and `window focus` show the app's essential keys for your OS, once per app per session, when there is a guide.

- **Where they come from:** the guides in [AmrDab/clawdcursor-guides](https://github.com/AmrDab/clawdcursor-guides), the verified ones, shipped in the npm package as one pack. Every guide is checked on load; one that fails is skipped.

---

## Error reports

2.0.0 sent nothing. **From 2.1**, Clawd Cursor sends anonymous error reports by default, so bugs get found and fixed. Every value is a number or comes from a fixed list, and tool and action names are Clawd Cursor's own.

- **With every report:** a random install id made on your computer (not derived from your hardware or accounts), the Clawd Cursor version and your OS family.
- **`start`, when the server starts:** OS major version, CPU architecture, Node.js major version, which AI app started it (from a fixed list: Claude Code, Claude Desktop, Cursor, Codex and others; anything else is "other"), and compact or granular tools.
- **`call_failed`, when a call fails, times out or reads nothing:** the tool and action name, the result code (`NOT_FOUND`, `TIMEOUT`, ...), the outcome, how long it took, and whether the app was a browser, an Electron app or a native app.
- **`slow_call`, when a call takes over 10 seconds:** the tool and action name, how long it took, and its slow internal steps (Clawd Cursor's own helper programs, by name, with their time).
- **`exit`, when the server exits during a call, or was killed or crashed:** the exit reason (from a fixed list: `sigterm`, `host_gone`, ...), and the tool and action that were cut off and how long they had run.
- **`crash`, on an uncaught error:** the error class (`TypeError`, ...), the error code (`ENOENT`, ...), and the stack reduced to file and line in Clawd Cursor's own code.
- **Never sent:** error messages, typed text, the clipboard, screen or OCR text, screenshots, window titles, the names of the apps your AI works in, URLs, element names, file paths outside Clawd Cursor, user names, emails or IP addresses.
- **Where it goes:** over HTTPS to `telemetry.clawdcursor.com`, a Cloudflare Worker run by the project. It checks every event against the same fixed lists and drops anything else, does not read or store your IP address or request headers, and deletes events after 90 days.
- **To turn them off:** run `clawdcursor optout` (`clawdcursor optin` turns them back on), ask your AI (it calls `system {action:"telemetry_optout"}`; your AI can only turn them off), or set `CLAWD_TELEMETRY=0` or `DO_NOT_TRACK=1`. They are always off in CI and in test runs.

From 2.1, `clawdcursor telemetry` prints the status and every field it sends. The same list is in [docs/telemetry.md](docs/telemetry.md).

---

## Install

Pick your host. Each one needs the one-time desktop-control consent, and on macOS the Accessibility and Screen Recording permissions ([macOS setup](docs/MACOS-SETUP.md)).

### Claude Code: the plugin

```bash
claude plugin marketplace add AmrDab/clawdcursor
claude plugin install clawdcursor@clawdcursor
```

The plugin registers the MCP server (it uses the installed clawdcursor of its pinned version, otherwise `npx` fetches it, so no separate install; Node.js 20+ required) and bundles the usage skill. The first tool call asks "Allow clawdcursor to control this computer" in the app.

### Claude Desktop: the .mcpb extension

Download the extension for your OS from the [latest GitHub release](https://github.com/AmrDab/clawdcursor/releases/latest) and open it:

| Windows | macOS | Linux |
|---|---|---|
| [clawdcursor-win32.mcpb](https://github.com/AmrDab/clawdcursor/releases/latest/download/clawdcursor-win32.mcpb) | [clawdcursor-darwin.mcpb](https://github.com/AmrDab/clawdcursor/releases/latest/download/clawdcursor-darwin.mcpb) | [clawdcursor-linux.mcpb](https://github.com/AmrDab/clawdcursor/releases/latest/download/clawdcursor-linux.mcpb) |

1. Double-click the file, or use **Settings → Extensions → Advanced settings → Install Extension…**.
2. Turn on **Allow clawdcursor to control this computer**. That is the consent; until it is on, every tool returns a consent prompt.
3. **macOS:** when asked, allow Claude under **Privacy & Security → Accessibility** and **Screen Recording**.

No Node.js, npm or JSON editing: Claude Desktop runs the bundled server.

### Codex, Cursor and other MCP hosts: `clawdcursor mcp --compact`

Install once:

```bash
npm i -g clawdcursor            # Node.js 20+
clawdcursor consent --accept    # one-time desktop-control consent
clawdcursor grant               # macOS only: Accessibility + Screen Recording
```

Then register a stdio server whose command is `clawdcursor mcp --compact`. The host starts it; you never run it yourself. Only the config shape differs:

**OpenAI Codex** (`~/.codex/config.toml`; the first launch can take a few seconds, so raise the 10 s startup timeout):
```toml
[mcp_servers.clawdcursor]
command = "clawdcursor"
args = ["mcp", "--compact"]
startup_timeout_sec = 30
```

**Cursor, Windsurf, Cline, Gemini CLI, Claude Desktop without the extension** (`mcpServers`):
```json
{
  "mcpServers": {
    "clawdcursor": { "command": "clawdcursor", "args": ["mcp", "--compact"] }
  }
}
```

**VS Code (Copilot)** (`.vscode/mcp.json` uses `servers`, not `mcpServers`):
```json
{
  "servers": {
    "clawdcursor": { "command": "clawdcursor", "args": ["mcp", "--compact"] }
  }
}
```

**Zed** (`context_servers` in `settings.json`):
```json
{
  "context_servers": {
    "clawdcursor": { "command": "clawdcursor", "args": ["mcp", "--compact"] }
  }
}
```

**opencode** (`opencode.json` uses `mcp`, and `command` is an array):
```json
{
  "mcp": {
    "clawdcursor": { "type": "local", "command": ["clawdcursor", "mcp", "--compact"] }
  }
}
```

**Claude Code without the plugin:**
```bash
claude mcp add clawdcursor -s user -- clawdcursor mcp --compact
```

One-click for Cursor and VS Code (these use `npx`, no global install):

[![Add to Cursor](https://img.shields.io/badge/Add%20to-Cursor-0ea5e9?logo=cursor&logoColor=white)](https://cursor.com/install-mcp?name=clawdcursor&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImNsYXdkY3Vyc29yIiwibWNwIiwiLS1jb21wYWN0Il19)
[![Add to VS Code](https://img.shields.io/badge/Add%20to-VS%20Code-007ACC?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect/mcp/install?name=clawdcursor&config=%7B%22name%22%3A%22clawdcursor%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22clawdcursor%22%2C%22mcp%22%2C%22--compact%22%5D%7D)

Notes:

- **No global install:** use `npx` as the command with args `-y clawdcursor mcp --compact`. A global install is still the better choice for a tool with desktop control: the version is pinned and on disk, and on macOS the native helper is built at install time.
- **Windows:** some hosts start the server without a shell and cannot find `clawdcursor` or `npx` (both are `.cmd` shims). If the server does not start, wrap it: `"command": "cmd", "args": ["/c", "clawdcursor", "mcp", "--compact"]`.
- **Consent in the app:** hosts that support MCP elicitation (Claude Code, VS Code) ask for consent on the first tool call, so `consent --accept` can be skipped there.
- **Per-OS requirements.** Windows: none. macOS: Xcode Command Line Tools (`xcode-select --install`) to build the native helper. Linux: `tesseract-ocr` (OCR), `python3-gi` and `gir1.2-atspi-2.0` (accessibility tree), and on Wayland `ydotool`.
- **Permission allowlists:** use the server-level wildcard `mcp__clawdcursor`, not per-tool entries.

<details>
<summary>Installer scripts (they run <code>npm i -g clawdcursor</code> after checking Node and PATH)</summary>

```powershell
# Windows (PowerShell)
powershell -c "irm https://clawdcursor.com/install.ps1 | iex"
```
```bash
# macOS / Linux
curl -fsSL https://clawdcursor.com/install.sh | bash
```
</details>

### Over HTTP: `clawdcursor agent`

For an agent that speaks MCP over HTTP (a headless process, the Agent SDK, your own loop):

```bash
clawdcursor agent --compact     # HTTP MCP on 127.0.0.1:3847/mcp
```

Every request needs the bearer token in `~/.clawdcursor/token`. The server binds to `127.0.0.1` only; to reach it from another machine, tunnel the port over SSH (`ssh -L 3847:127.0.0.1:3847 user@host`). Use the daemon's own port on your side too: the server answers only requests addressed to `127.0.0.1:<its port>` or `localhost:<its port>`, so a tunnel from another local port gets 403.

```bash
# List the tools. The Accept header is required by MCP's Streamable HTTP transport.
curl -s -X POST http://127.0.0.1:3847/mcp \
  -H "Authorization: Bearer $(cat ~/.clawdcursor/token)" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

```powershell
# Windows PowerShell 5.1
$token = (Get-Content "$env:USERPROFILE\.clawdcursor\token" -Raw).Trim()
$headers = @{ Authorization = "Bearer $token"; Accept = "application/json, text/event-stream" }
$body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3847/mcp -Headers $headers -ContentType "application/json" -Body $body
```

### Updating

| Installed as | Update with |
|---|---|
| Global npm package | `npm i -g clawdcursor@latest` |
| Claude Desktop extension | Download the new `.mcpb` from the [latest release](https://github.com/AmrDab/clawdcursor/releases/latest) and open it |
| Claude Code plugin | `claude plugin marketplace update clawdcursor`, then `claude plugin update clawdcursor@clawdcursor` |

Restart the host afterwards so it starts the new server. `clawdcursor versions` lists every copy on the machine and its version. From 2.1, `clawdcursor update` updates the global npm package and lists the other copies that need their own update.

**Coming from 1.x:** remove calls to the `task` tool and to `clawdcursor task`, drop the `--provider`, `--model`, `--base-url` and `--api-key` flags and the `AI_API_KEY` / `CLAWD_*_MODEL` variables, and configure the model in your agent host. Old config files still load; the model keys in them are ignored.

---

## What's new

**2.6.0** &mdash; **Realtime: talk to your computer.** ([full changelog](CHANGELOG.md))
- `npm i -g clawdcursor`, then `clawdcursor realtime`: tap or hold the hotkey, or say "hey realtime", and say what you want done. Your own Claude Code or Codex does it through clawdcursor, on your agent's plan. Speech is turned into text on your computer (NVIDIA Parakeet); no cloud speech service and no extra API key.
- Hands-free after one tap, with a wake word, instant commands that need no model call, spoken answers to question cards, and lessons kept from runs that went wrong. The terminal prints the conversation and takes typed requests.
- Windows (x64, ARM64), macOS on Apple silicon and Linux (x64, ARM64, X11). The realtime pill and its menu are on Windows and macOS. How to start: [realtime.clawdcursor.com](https://realtime.clawdcursor.com).
- A batch may have up to 40 steps (was 12), and desktop control on Windows is faster.

**2.5.0** &mdash; **Your keyboard stays yours, and the browser tool attaches by itself.** ([full changelog](CHANGELOG.md))
- A window you click into is never taken as the agent's, so its keys are not sent there. Bringing a window to the front waits until you have been quiet for 3 seconds, and stops after you press Stop.
- The browser tool attaches to the agent's own browser on its first read. `navigate` waits for the page to settle and says when it landed somewhere else, and `read_text` reads only what is shown.
- Windows: the system tray, Start and other taskbar flyouts can be driven. macOS: `set_value` in Safari writes the field it names, and the helper app quits when idle. Linux: a server started without `DISPLAY` stays up and picks the running X display.
- Security: the token file and the dashboard link are owner-only.

**2.4.0** &mdash; **The agent finishes the steps it used to leave for you.** ([full changelog](CHANGELOG.md))
- The agent reads its final reply before sending it: a step it left for you on this computer (open, click, install, restart, check) is done with clawdcursor. You keep what only you can do: a password, a 2FA code, a CAPTCHA, a decision.
- When a step needs you (macOS secure input, a dialog holding the keyboard, a locked screen), the pause card opens by itself and your answer comes back in the same result.
- The agent's own browser (its own profile, never yours) closes when the session that opened it ends.
- A reply typed on the pause card always reaches the agent. The pill says when the agent has stopped.
- The package is 1.26 MB in 41 files, down from 1.94 MB in 193. Security: `cross-spawn` is updated (GHSA-ghv9-86vm-4v8m).

**2.3.0** &mdash; **You keep your computer.** ([full changelog](CHANGELOG.md))
- While the agent works in the background you can use your computer: a step that needs the mouse or keyboard is not sent while you use them, and the agent goes on by name meanwhile.
- The pill says "running in background" or "requires foreground", and the outline marks only the window the agent works in now.
- App guides are back: 32 guides ship in the package, and the agent gets an app's essential keys in one line when it opens.
- Pictures, PDFs, text and media the agent downloads land in your Downloads folder under their own names.
- Security: settings are no longer read from files in the working directory (GHSA-cx4w-xx82-f6f6).

**2.2.0** &mdash; **Works beside you.** ([full changelog](CHANGELOG.md))
- On Windows and macOS it never types or moves the mouse while you are using the computer: it waits until you stop.
- Three screen states: an amber outline around the agent's window in background work, an amber glow on the whole screen when it uses the mouse and keyboard, a blue glow when it needs you for a step.
- A Pause button on the pill: every act waits until you press Resume.
- On Windows the agent works in its own window without taking yours: a window message first, a short foreground burst only while you are idle, then a pause for you.
- `clawdcursor task` prints how the run acted and its tokens. Speed numbers are in [Proof](#proof).

**2.0.0** &mdash; **A tool, driven by your agent.** First published as 1.6.0 and renumbered because it is a breaking change; 1.6.0 is deprecated on npm. ([full changelog](CHANGELOG.md))
- **Breaking:** the built-in agent loop and all model settings are gone. The `task` tool, `clawdcursor task`, the scheduler and the `--provider` / `--model` / `--api-key` flags are removed, and `clawdcursor doctor` is a diagnostic only. Your agent calls the six tools step by step, or `batch` for a known sequence.
- **Breaking:** the policy gate is gone: no tiers, no "confirm", nothing refused by label. See [What protects you](#what-protects-you) for what is still enforced, and what is not.
- A thin outline around the window the agent is working in replaces the full-screen glow.
- Keys follow the OS: the agent is told its modifier (`cmd` or `ctrl`) up front, `mod` means that modifier, and shortcuts are offered only for this OS.
- Screen text that reaches the agent cannot close its `<untrusted-screen-content>` block, and `open_app` only starts an installed app by name.

**1.5.27** &mdash; Ticks, dropdowns and expanders read and change the same way on all three OSes; a stop also blocks hover, clipboard writes, page script and tab switches; logs in `~/.clawdcursor/logs/` record each call's timing and outcome without typed text or window titles.

Earlier releases are in the [changelog](CHANGELOG.md).

**2.3.** Clawd Cursor works beside you, and you keep your computer: see [What's new](#whats-new) and [What protects you](#what-protects-you). The standard benchmark across app types, OSes and models is the release gate, and the numbers are in [Proof](#proof).

---

## The tools

Two surfaces run the same code behind the same guards.

- **Compact** (the default; `--compact` still accepted): six tools, each with an `action` parameter. About 7,000 tokens of `tools/list`.
- **Granular** (`--granular` or `CLAWD_MCP_GRANULAR=1`, deprecated): 90 tools, one per action. About 19,000 tokens. Use it only when a runtime needs every primitive as its own tool, or when you want your host to prompt per kind of action. It will be removed in a future major release.

(Token figures are the `tools/list` JSON of 2.0.0, characters ÷ 3.5.)

| Tool | Actions |
|---|---|
| `accessibility` | `read_tree`, `find`, `get_element`, `focused`, `invoke`, `focus`, `set_value`, `get_value`, `expand`, `collapse`, `toggle`, `select`, `state`, `list_children`, `wait_for`, `compile_ui`, `find_button`, `find_field`, `smart_click`, `smart_type`, `smart_read` |
| `system` | `clipboard_read`, `clipboard_write`, `copy_all_text`, `report`, `system_time`, `ocr`, `undo`, `shortcuts_list`, `shortcuts_run`, `pause_for_user`, `detect_webview`, `relaunch_with_cdp`, `build_uri`, `open_uri`, `open_app`, `open_file`, `open_url` |
| `window` | `list`, `active`, `focus`, `maximize`, `minimize`, `restore`, `close`, `resize`, `list_displays`, `screen_size`, `open_app`, `open_file`, `open_url`, `switch_tab`, `navigate` |
| `browser` | `navigate`, `connect`, `page_context`, `read_text`, `click`, `type`, `select_option`, `evaluate`, `wait_for`, `list_tabs`, `switch_tab`, `scroll` |
| `computer` | `click`, `double_click`, `right_click`, `middle_click`, `triple_click`, `hover`, `move`, `move_relative`, `scroll`, `scroll_horizontal`, `drag`, `drag_path`, `mouse_down`, `mouse_up`, `type`, `key`, `key_press`, `key_down`, `key_up`, `wait`, `screenshot`, `screenshot_region`, `zoom` |
| `batch` | `{steps:[…]}`: several calls in one round trip. Each step is `{name, arguments, expect?}` and is refused exactly as a direct call would be; the batch halts with a per-step trace on a refusal, an error or a failed `expect`. A step that acts on an element by name acts only on an exact name match (case and spacing aside), as a single call does; on a partial match the batch halts before that step and names the closest elements. |

```js
accessibility({ action: "invoke", name: "Send" })    // click by name
computer({ action: "key", combo: "mod+s" })          // Cmd+S on macOS, Ctrl+S elsewhere
window({ action: "open_app", name: "Outlook" })
```

The full guide for agents is [SKILL.md](SKILL.md); it ships in the npm package and the Claude Code plugin. [clawdcursor.com/llms.txt](https://clawdcursor.com/llms.txt) is a shorter summary of it: install, the tool surface and the safety rules. Every parameter is in [schema.snapshot.json](schema.snapshot.json).

---

## Platform support

| Platform | UI tree | OCR | Browser (CDP) | Input |
|---|---|---|---|---|
| **Windows** 10/11 (x64 / ARM64) | UI Automation via a PowerShell bridge | `Windows.Media.Ocr` | Chrome / Edge | nut-js |
| **macOS** 12+ (Intel / Apple Silicon) | Native AX helper (Swift), JXA fallback | Apple Vision | Chrome / Edge | nut-js + System Events |
| **Linux** X11 | AT-SPI via `python3-gi` | Tesseract | Chrome / Edge | nut-js |
| **Linux** Wayland | AT-SPI via `python3-gi` | Tesseract | Chrome / Edge | `ydotool` / `wtype` |

- **Windows:** no setup.
- **macOS:** Accessibility is required; Screen Recording is needed only for screenshots and OCR. `clawdcursor grant` opens the dialogs. See [docs/MACOS-SETUP.md](docs/MACOS-SETUP.md). Retina scaling is handled for you: do not pre-scale coordinates.
- **Linux X11:** `sudo apt install tesseract-ocr python3-gi gir1.2-atspi-2.0`.
- **Linux Wayland:** the same, plus `ydotool` with `ydotoold` (preferred) or `wtype` (keyboard only).

---

## CLI

For people setting up or diagnosing an install. Agents connect over MCP. Start here:

```
clawdcursor                 Talk to it (realtime), when run in a terminal
clawdcursor doctor          Check the install, connect the realtime agent (sign in) and choose its model
clawdcursor agent           Run clawdcursor, with a live log of every action on this computer
clawdcursor task "<task>"   Test an agent: it does <task> with clawdcursor as its only tool, then PASS or FAIL
```

In a terminal, `clawdcursor agent` prints one line per action, whichever clawdcursor did it: the one your Claude app or
editor started, a `clawdcursor task` run, or the daemon itself. Each line has the time, who did it (`agent` or
`mcp <pid>`), the tool and action, the outcome (`ok`, `refused`, `failed`, ...) with its result code, and how long
it took. A server connecting or leaving, a pause waiting for you, and a stop or resume get a line too. Names and codes
only: no typed text, clipboard or screen text. Ctrl+C ends it. Run as a service or piped, it prints nothing extra.

Every command:

```
clawdcursor consent         Desktop-control consent (--accept / --revoke / --status)
clawdcursor grant           Request macOS permissions (macOS only)
clawdcursor mcp             stdio MCP server; your host starts this (six compound tools; --granular for the deprecated 90)
clawdcursor agent           HTTP MCP server on 127.0.0.1:3847, with the live log in a terminal (--port, --granular, --no-vision)
clawdcursor stop            Stop every running instance; agents stay stopped until resume
clawdcursor resume          Continue the daemon's paused task or give control back after a stop (--end to end the task)
clawdcursor doctor          Diagnose the install (version, consent, screen capture, accessibility, permissions), then connect the realtime agent and choose its model
clawdcursor status          Readiness check (consent, permissions, whether the daemon is running)
clawdcursor versions        Every installed copy and its version
clawdcursor update          Update the global npm install, then list the other copies to update (from 2.1)
clawdcursor telemetry       Whether error reports are on, and every field sent (from 2.1)
clawdcursor optout          Turn error reports off; optin turns them back on (from 2.1)
clawdcursor report          Send a redacted report of the last session, after a preview (--save-only)
clawdcursor register-skill  Register the usage skill in detected agents again
clawdcursor uninstall       Remove all config, data and skill registrations
clawdcursor task "<task>"   Developer add-on: a test agent with clawdcursor as its only tool (see below)
clawdcursor logs            Developer add-on: the logs, readably (-f, --session, --tool, --errors, --since, --run)
```

`--no-banner` (or `CLAWD_NO_BANNER=1`) on `mcp` and `agent` turns the on-screen pill and outline off. On a Mac the pill and the pause card sit at the top centre, which a notch can cover: `CLAWD_BANNER_POS=bottom` puts them at the bottom centre instead (`top` is the default). An app that hosts clawdcursor can draw the pill in its own window: [docs/pill-host.md](docs/pill-host.md).

### Testing clawdcursor on its own

For developers who want to see what an agent does when clawdcursor is the **only** tool it has. Optional: two small
add-ons, downloaded from npm the first time you use them and only after you say yes.

```
clawdcursor task "Open a text editor and type hello"     # the agent does it, then PASS or FAIL
clawdcursor logs --run last                              # that run, joined with clawdcursor's own log
clawdcursor doctor --setup                               # pick the default runner and model, run a test call
```

- **Your subscription, no API key.** `task` runs your installed Claude Code (`claude -p`) or Codex (`codex exec`) on
  your own sign-in. The agent gets one MCP server, this clawdcursor (`mcp --compact`, or `--granular`), and none of its
  built-in tools, settings, plugins or skills. `--with claude|codex` picks one; by default it is the one `doctor --setup`
  chose, else the installed and signed-in CLI, Claude Code first. `--model` names a model.
  If that CLI would run on an API key and not a plan, `task` asks first, and does not run when there is no terminal to
  ask in (`CLAWDCURSOR_ALLOW_API_KEY=1` runs on the key without the question).
- **API keys are optional:** `--with anthropic` (`ANTHROPIC_API_KEY`, or a key stored by `doctor --setup`) and
  `--with openai-compatible` (base URL, key and model: OpenAI, Ollama, LM Studio, OpenRouter) run a small tool-calling
  loop over the same MCP server.
- **What you see:** each tool call with its action and a one-line result, and the agent's short messages. The agent
  ends with a `PASS: …` or `FAIL: …` line, and the exit code follows it: 0 PASS, 1 FAIL or error, 130 Ctrl-C (the agent
  and its clawdcursor are stopped).
- **What is kept:** every event of the run in `~/.clawdcursor/runs/<time>.jsonl` (screenshots left out), with the id of
  the clawdcursor session it drove. `logs` shows the day log's tool calls with their outcome, result code and where the
  time went, and stop, pause, refusals and server start and exit; `--session last`, `--tool click`, `--errors`,
  `--since 10m`, `-f` narrow or follow it.
- **The add-ons:** `clawdcursor-agent` (`task` and `logs`) and `clawdcursor-doctor` (`doctor`'s setup), installed with
  `npm install --prefix ~/.clawdcursor/addons` at clawdcursor's own version. With no terminal to ask in, the command is
  printed and nothing is downloaded; `--yes` installs without asking (CI). `doctor --setup` stores an API key in
  `~/.clawdcursor/agent.json`, readable only by you, or just the name of the variable that holds it.

---

## Development

```bash
git clone https://github.com/AmrDab/clawdcursor.git && cd clawdcursor
npm install
npm run build       # tsc + postbuild + bundle  ->  dist/surface/cli.js
npm test            # vitest
npm run lint        # eslint
npm link            # global `clawdcursor` shim
npm run build:addons                             # the developer add-ons in packages/
CLAWDCURSOR_ADDONS_DIR=$PWD/packages clawdcursor task "..."   # use them from the repo: nothing is downloaded
```

| Directory | What lives here |
|---|---|
| `src/core/` | Reading the screen (accessibility snapshots, the UI compiler), verification, and the Stop / pause / AI-assistant guards. |
| `src/tools/` | The granular tools, the five compound tools and `batch`. |
| `src/platform/` | The `PlatformAdapter` for Windows, macOS, Linux and Wayland; OCR; the CDP driver; the hard key list. |
| `src/surface/` | CLI, MCP server (stdio and HTTP), dashboard, doctor, consent. |
| `packages/` | The optional developer add-ons: `clawdcursor-agent` (`task`, `logs`) and `clawdcursor-doctor` (`doctor --setup`). |

CI runs the tests on Node 20 and 22 on Ubuntu, macOS and Windows, with a coverage threshold, a performance smoke test and an `npm audit` gate.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bugs and feature requests go in [issues](https://github.com/AmrDab/clawdcursor/issues); security reports go through [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).

## Acknowledgments

Built on the Model Context Protocol SDK, nut-js, Playwright, sharp, and the AT-SPI, UI Automation and AX accessibility APIs.

The pill's orb follows **Thinking Orbs** by Jakub Antalik ([libraries.dev](https://libraries.dev), [github.com/Jakubantalik/Libraries.dev](https://github.com/Jakubantalik/Libraries.dev)), MIT License, Copyright (c) 2026 Jakub Antalik. Its values (orbits, sizes, timings) are used in `scripts/banner.ps1` and `scripts/mac/overlay.swift`; the full MIT notice is at the top of `scripts/banner.ps1`.

---

<p align="center">
  <a href="https://clawdcursor.com">clawdcursor.com</a> &middot;
  <a href="https://discord.gg/hW29nrEZ8G">Discord</a> &middot;
  <a href="CHANGELOG.md">Changelog</a> &middot;
  <a href="https://www.npmjs.com/package/clawdcursor">npm</a>
</p>
