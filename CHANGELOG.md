# Changelog

All notable changes to Clawd Cursor will be documented in this file.

## [2.6.3] - 2026-12-30

### Added
- **`clawdcursor doctor` connects the realtime agent.** After its checks it shows Claude Code and Codex with how each is
  signed in, signs you in when needed (the agent's own sign-in, in your browser), and lets you pick the model. The
  questions about the test agent behind `clawdcursor task` are now only in `clawdcursor doctor --setup`.
- **Realtime: choose any model your agent has.** Codex's models are listed in `doctor` and in the pill's right-click
  menu; before, only its default could be chosen. In `doctor` the name of any other model can be typed.
- **Realtime: sign in to Claude Code or Codex from the pill.** In the right-click menu, under Model, an agent that is not
  signed in now has a "Sign in to ..." row. It opens the agent's own sign-in in your browser, and realtime uses that
  agent once you are signed in. "Cancel sign-in" ends it, and so do five minutes without an answer.

### Changed
- **Realtime and `clawdcursor task`: an agent that is not signed in is no longer a dead end.** The question before
  running on an API key now also offers to sign in now, or to use the other agent when that one is signed in. Enter
  signs in; before, it stopped. Using the key now takes the word `key`, never a number. A signed-out agent with no key
  gets the same question from realtime.
- Realtime says at the start how to change the agent or model.
- With no agent chosen, realtime takes the one that is signed in to a plan before one that would run on an API key.

### Fixed
- **Codex that cannot say how it is signed in, with `CODEX_API_KEY` set, is asked about like any other key.** Before, it
  ran without the question.
- **Pill menu on Windows: a long list no longer runs off a small screen.** The rows move closer so that Stop and Quit stay
  on it.

## [2.6.2] - 2026-12-28

### Fixed
- **Realtime: talk with a "yes" in it no longer approves a card about sending, deleting or paying.** A spoken yes counts
  at once only when it says nothing the card did not ("yes", "go ahead", "yes, send it"). Anything longer, such as "yes,
  change it to Friday" or a sentence said to someone else, presses nothing and is not sent: the card asks "Was that a
  yes? Say "yes" or "no"." A yes then sends the whole sentence, so a change you asked for is not lost.
- **Realtime: "first" or "second" in a sentence no longer picks an option.** "Let me check first" picked a card's first
  option, on any card. The number words now count only in a phrase that picks ("the first one", "go with the second").

## [2.6.1] - 2026-12-20

### Fixed
- **Realtime: every question card is answered by voice.** A card listens for your answer right away, also when realtime
  was dormant: no wake word is needed. Only speech at the microphone counts, so talk across the room answers nothing.
- **Realtime: a spoken answer to a card's text box can be any length.** Your words show in the box as you speak and are
  sent when you stop; what you add before then joins them. Words that stop mid-sentence ("okay, let's say um") wait for
  the rest, or say "send it". Fillers alone answer nothing.
- **Realtime: pick a card's option by voice.** Say its name at any length, a near match or its number ("the second one").
  Anything else you say clearly to a card with options goes to the agent as your reply. "Stop" or "Cancel" picks the
  card's option of that name when it has one.
- **Pill: no words are cut.** Every long line rolls through all its rows, older lines too, on Windows and macOS. Steps
  show whole, a text over the limit ends on a whole word, and a long answer stays until its last row has been read.
- **A stopped request does nothing more.** When realtime stops a request (a stop word, "hey realtime", a new
  instruction, the pill's Stop), a step its agent had already sent is cancelled with it: it does not run when you click
  Resume, and the request's question is closed so its answer does not reach your next request. In every MCP host, a
  tool call the host cancels no longer acts: a call waiting on Pause or on you ends at the cancel, and a batch runs no
  further step. Other calls and sessions are not affected.
- **Realtime: a "yes", "sure", "okay" or "no" said to a card with options** that names none of them reaches the agent
  as your reply.
- **Realtime and `clawdcursor task` ask before running on an API key.** If Claude Code or Codex is not signed in to a
  plan and would run on an API key, you are asked first: use the key (requests are billed to that key's account), or
  stop and sign in. With no terminal to ask in, nothing runs. Set `CLAWDCURSOR_ALLOW_API_KEY=1` to run on the key
  without the question.
- **Codex signed in to a plan no longer picks up `CODEX_API_KEY` from the environment.** It runs on your plan. The pill
  menu does not switch to an agent that is on an API key.
- **Realtime: the request after an idle period, a Stop or a model change starts sooner.** Claude Code is started ahead
  of the request; it waits and makes no model call.
- **`points` is accepted for `path`** in computer click, drag and drag_path, in single calls and batch steps, and
  realtime's drawing guidance names `path`. A drawing no longer loses a turn to that name.
- **The server exits cleanly when the host closes the connection.** A write to a closed stdout or stderr was reported
  as a crash (EPIPE) and could skip the exit steps (closing the agent's browser, saving error reports). A helper process
  that exits early (the Windows bridge, the clipboard tools) can no longer crash the server on a write to it.
- **`clawdcursor task`: "Invalid API key" and "Not logged in" now say how to sign in again.**

## [2.6.0] - 2026-12-19

### Added
- **Realtime: talk to your computer.** Run `clawdcursor realtime` in a terminal (plain `clawdcursor` too), tap or hold the
  hotkey, or say "hey realtime", and say what you want done. Your own Claude Code or Codex carries it out on the desktop
  through clawdcursor, on your agent's plan: no cloud speech service and no extra API key. Windows (x64, ARM64), macOS
  on Apple silicon and Linux (x64, ARM64, X11); macOS on Intel is not supported. How to start:
  https://realtime.clawdcursor.com, full guide: docs/realtime.md.
- **Two commands from install to talking:** `npm i -g clawdcursor`, then `clawdcursor realtime`. The first start in a terminal
  asks the one-time desktop-control consent itself (the same question as `clawdcursor consent`), then installs the
  add-on and the speech model on its own, announced (`Setting up realtime (Ctrl+C cancels).`). A machine realtime does
  not support (such as macOS on Intel) is told so before anything is downloaded.
- **Speech stays on your computer.** Speech is turned into text on-device with NVIDIA Parakeet (sherpa-onnx on ONNX
  Runtime). The first start installs three small npm packages and the speech model, a download of about 488 MB (about
  640 MB unpacked), printing each step and its size. Nothing is installed globally; delete `~/.clawdcursor/voice` to
  remove it. Without a terminal it downloads nothing and prints the command to run (`--yes` installs there too).
- **Hands-free, with a wake word.** One tap and it listens hands-free; after about 45 s with nothing said to it, or
  speech that was not for it, it goes dormant until "hey realtime" or the hotkey. The wake word is heard by the speech
  model itself (the first 2 s of what is said while dormant), so there is no second model; on a computer too slow for
  it (2 s of speech decoded in over 0.7 s) it is off and you tap instead. Tapping the hotkey to go dormant drops the
  hands-free requests still queued (the running one continues; typed and held-key requests stay). Hands-free acts only on speech clearly meant for it, decided on your computer.
- **A hands-free sentence that stops mid-way waits for the rest.** Speech ending on "the", "of", "and", "to" or a comma
  waits up to 3 s and is joined with what follows, whatever its length, before it is judged or sent.
- **Talk over it to stop it.** While a request runs, "hey realtime" stops it (what follows the phrase is the new request),
  and hands-free so do "stop", "cancel", "wait" and "hold on", heard at your first 0.3 s pause or 1.5 s in. A new
  instruction that stands on its own stops it and runs instead; "and then ..." and "make it bigger" are queued; talk in
  the room is ignored and neither stops the work nor waits in the queue.
- **A reaction in front of an instruction does not hide it.** Hands-free, "Perfect. Now add another one." and "Looks
  good, close it" are taken as the instruction that follows the reaction; a reaction by itself is still not a request.
- **A question overheard while it works is not run afterwards.** While a request runs, a hands-free question is queued only
  when it is put to realtime: it says "you" or "your" ("are you done?"), or it adds to the task ("and then is it saved?").
  Any other question ("is it done?") is ignored as talk in the room; ask it after Done.
- **A stop says what it heard, and never sends realtime dormant.** Each stop prints its cause (`Stopped (heard "wait").`,
  `Stopped (heard "hey realtime").`, `Stopped (typed "stop").`, `Stopped (the pill).`). A sentence whose start stopped
  the work was said to realtime: it stays listening, sends the rest on only if it is an instruction, and takes what you
  say next as for it.
- **After a stop, the next request knows what was going on.** A stop ends the agent's conversation, so the request
  after a run that was stopped, ran out of time or failed starts with one short note: your own words for that request,
  how it ended and after how long, and the names of the tools it had called (never screen text, never the agent's
  reply). A run that ends normally clears it.
- **Questions to realtime after its answer are heard.** The 20 s follow-up window is counted from when you began to
  speak, so a long sentence does not fall outside it, and in it a question put to realtime itself ("what do you mean
  ...", "why did you ...", "what took you so long", "can you hear me") counts at any length.
- **Realtime changes what is there.** The agent is told to change work you can see in place (fill, recolour, move,
  resize, edit) and never to delete or redo it unless you asked.
- **Claude Code runs on your plan even with an API key in the environment.** When `ANTHROPIC_API_KEY` or
  `ANTHROPIC_AUTH_TOKEN` is set and Claude Code is signed in to a Claude plan, realtime, its review call and
  `clawdcursor task` start Claude Code without them, and realtime says at the start which one it runs on. Not signed
  in to a plan: the environment is left alone.
- **The app opens while you are still speaking.** In "open Paint and draw a horse", Paint opens about 1.5 s in and the
  agent gets the rest with a note that it is open. Only open, switch to and go to a site run ahead of the sentence.
- **The speech model is chosen for your computer.** The default is Parakeet 0.6B v3 (25 languages). On a computer that
  decodes it too slowly and has an English system language, realtime fetches Parakeet 110M (108 MB, English only, about
  2 to 5 times faster), tries it and uses it if it passes. A model you pick yourself is never replaced.
- **Instant commands** run through clawdcursor with no model call, in well under a second: open, switch to, close,
  minimize and maximize an app, scroll, back and forward, new and close tab, type text, go to a site, and media keys
  (Windows and Linux). A request that starts by opening an app has that part run at once and the rest sent to your
  agent; anything else with a second clause, or about sending, deleting or paying, goes to your agent whole.
  `--no-instant` turns them off.
- **`clawdcursor hotkey`** chooses the keys you hold to talk and saves them (`--hotkey` overrides it for one run).
  Defaults: Ctrl+Win on Windows, Ctrl+Cmd on macOS, Ctrl+Super on Linux. A modifier-only chord types nothing into the
  app in front.
- **`clawdcursor doctor --setup` has a Realtime step** to choose Claude Code (its default, Sonnet 5.5, Opus 5.5 or
  Haiku 5.5) or Codex. `--agent` and `--model` override it for one run, and the Ready line names the model when one is chosen. Plain
  `clawdcursor doctor` in a terminal offers the same step; changing it keeps the settings saved from the pill menu.
- **Answer a question by voice.** When clawdcursor asks a question on its pause card, a short answer ("yes", "no", "the
  second one", an option's name) counts as the click. Longer or looser speech is not taken as an answer. If the card
  arrives while realtime is dormant, a spoken answer counts only after the wake phrase ("hey realtime, yes") or with
  the hotkey held; typing or clicking always works, and when you were already talking to it a plain "yes" works.
- **A text box on a card is filled in by voice, hands-free.** When the agent asks for a typed reply ("What is your
  age?"), say it: an answer of up to 12 words spoken at the microphone, or after "hey realtime", is sent as you said it. Talk across the
  room fills nothing in; holding the hotkey to dictate, typing and clicking still work.
- **The pill says Realtime while realtime runs.** The pill and the question card of a `clawdcursor realtime` run are
  labelled "Realtime" on Windows, macOS and Linux; with any other agent they say "ClawdCursor" as before.
- **The terminal stays an interface.** It prints the conversation; a line you type is a request (no wake word needed),
  a typed `y` or `n` answers a question card, and a typed `exit` or `quit` ends realtime.
- **Stopping.** `clawdcursor stop`, Ctrl+C or a typed `exit` / `quit` ends realtime. Saying or typing "stop", or Escape
  while holding the hotkey, cancels the request in flight and realtime keeps running. Stop on the pill halts the work
  and keeps realtime and the pill, idle; the next request gives control back. One realtime runs at a time. A stopped
  clawdcursor server is restarted once, and a request over 10 minutes is stopped.
- **The microphone recovers on its own.** If it is lost (unplugged, or taken by another app) realtime says "Microphone
  lost", reopens it with a growing wait, and says "Microphone is back" once audio flows again.
- **Realtime learns from runs that went wrong.** After a failed or slow run, or when your next request says it was
  wrong, one tool-less call to your own agent turns the run's step names and error codes (never screen text) into one
  sentence about what to do next time, saved to `~/.clawdcursor/realtime/lessons.md` (plain text you can edit, at most
  50, URLs and paths removed). Relevant lessons go with later requests as notes that never authorize anything.
- **Done lines show certainty.** Each step is scored from clawdcursor's own evidence (a value read back 95, a window
  confirmed in front 90, a click by coordinates 40), the agent checks once before finishing, by name or on a canvas with
  one screenshot, only when a step is under 80%, and the Done line prints the task's score.
- **Realtime picks the route by what the task is on.** A web task that does not need your sign-ins goes through the
  `browser` tool in clawdcursor's own browser (read and clicked through the DOM, no screenshots); a site you are signed
  in to and desktop apps are driven by element names, labels and shortcuts; only drawing or moving things on a canvas
  starts with a screenshot, then sends every stroke in one batch (up to 40 steps). "The note" or "this" means what is
  in the app in front. Lessons follow the same rule: one that recommends a screenshot or clicking by coordinates is
  neither saved nor sent, except for drawing or canvas work.
- **The realtime pill (Windows and macOS).** A microphone with level bars while it records, the last three lines of the
  conversation under the bar, a Listen button while it is idle or dormant, and a right-click menu to change the agent
  and model, speech model, wake word, microphone or hotkey, open Lessons, send a report, pause, stop or quit; each
  choice is saved and used at once. A line too long for the pill rolls up like a teleprompter, and a double-click
  copies a line. On Linux the usual pill shows while the agent works, without these lines or the menu, and realtime's
  messages print in the terminal.
- **macOS: the hotkey works through a small key watcher.** It is built on first use with the Xcode command line tools
  (`xcode-select --install`, `swiftc`) and needs Input Monitoring for the terminal. It reports modifier keys, Escape
  and the hotkey's own keys only, never what you type. If it cannot be built or run, realtime says why and keeps
  running without the hotkey. Realtime also needs Microphone permission for the terminal.
- **Send report (optional, Windows and macOS).** The pill menu's Send report row asks first; only Resume sends. For
  each of your last 20 troubled requests the report holds the request text (cut at 300 characters), a correction you
  made, the reasons it was flagged, its lesson, and each step's name, time and error code (a failed step's text is
  reduced to its code); also your lessons, the clawdcursor and add-on versions, system, agent and model, speech model,
  whether the wake word is on, and your anonymous telemetry id when telemetry is on. Never sent: screenshots, screen
  text, audio or step text. It is kept 90 days, and the copy sent is saved in `~/.clawdcursor/realtime/reports/`.
- **`BATCH_TOO_LONG`.** A batch over the step limit is refused with its own result code.

### Changed
- **A batch may have up to 40 steps** (was 12), so a drawing can be planned in one batch. Every limit the agent is told
  (batch steps, click-path points and time, pause wait, card limits, wait and key-repeat ranges) comes from the constant
  the code enforces, with a test that checks the served text.
- **A call missing a required field also names the fields that action does not take** (`missing required field(s):
  path. It does not take: points.`), so the agent fixes the call at once.
- **Faster desktop control on Windows.** The PowerShell bridge is warmed at server start; opening an app, listing
  windows, finding an element by name, focusing and maximizing a window run in the warm bridge; a drag is one round
  trip instead of one per point; a full screenshot overlaps its window reads with the capture.
- **Opening a URL in a browser that is already open** shows the page as a tab instead of a new window.
- **Input is bound to the window the agent opened or focused, by its handle**, not to any window of the same app.
- **The pill is sharper and its text heavier (Windows).** It is drawn at each monitor's own DPI with smooth corners and
  shadow, round Pause and Stop buttons, and an animated orb for working, listening and idle; its text is one weight
  heavier. The orb animates at about 4 frames per second when idle and 30 only while active. Its geometry is ported from
  Thinking Orbs (MIT); the notice is in `scripts/THIRD_PARTY_NOTICES.md`.

### Fixed
- **An act by name lands only on an exact name match.** `invoke`, `focus`, `set_value`, `toggle`, `select`, `expand`,
  `collapse`, `smart_click`, `smart_type` and browser `click` / `type` by text or label act only on an element whose name
  is the one asked for; case, spacing, an access-key `&`, a trailing colon, a trailing ellipsis ("Save As…") and a shortcut suffix aside. A name that only
  starts with or contains it ("Blue" for "Blue-gray", "Save" inside "Save as") is no longer acted on: the call does
  nothing, returns `AMBIGUOUS` and lists the exact names to send instead. A single call and a `batch` step behave the
  same; a batch halts before that step and names the closest elements. Reads (`find`, `state`, `get_value`, `read_tree`,
  `wait_for`, `expect`) and window titles still match partly. `shortcuts_run` runs only a listed intent: one letter off ("redoo") presses nothing
  and asks "did you mean", and an app's own shortcut now beats a generic one of the same intent ("forward" in a mail app
  forwards the message instead of pressing the browser's forward key). In realtime, a spoken card answer is taken only when it names one option, and "close" /
  "switch to" / "minimize" an app goes by the app's process, not by a window title that holds the word.
- **The pill works on Windows with a non-UTF-8 code page** (for example Chinese, Korean or Japanese Windows).
- **A refusal is never reported as `UNKNOWN`:** every refusal a tool writes maps to its own result code.
- **Drags draw on every Windows canvas.** Each pointer move is now a real mouse event, queued in order with the press and
  the release, so a drag is no longer lost on a canvas that reads pointer input. `drag_path` and `mouse_down` rest on the
  point and hold the button before moving, a two-point path is moved as a line, and `mouse_down` / `mouse_up` take `x`,
  `y` and `space` as `click` does.
- **The agent's browser is used only when clawdcursor can prove it is its own.** It now starts on a free port that the
  browser picks, and is attached to, reused or closed only when the browser running on the agent's profile confirms it;
  no fixed port (formerly 9333) is treated as the agent's browser. `CLAWD_AGENT_CDP_PORT`, when set, still names it.

### Security
- **Realtime cannot answer its own questions.** Only a card clawdcursor itself opened can be answered by voice. The link
  between realtime and its clawdcursor server is localhost-only with a per-run token and passes only the standard tool
  methods. The agent runs with clawdcursor as its only tool, in an empty temporary folder.
- Speech model downloads are checked against their published size and SHA-256, and the speech packages are installed
  from a shipped lockfile with install scripts off.
- Trace files (`CLAWD_AGENT_TRACE`, `CLAWD_WAKE_TRACE`) are opt-in and local only, and no audio is saved unless you pass
  `--save-audio`.

## [2.5.0] - 2026-12-15

### Security
- The daemon token file `~/.clawdcursor/token` is made owner-only (0600) after every write, also when an older version
  or a loose umask left it readable, and `~/.clawdcursor` is created owner-only (0700). macOS and Linux.
- The dashboard sets its session-token cookie only for the link with the key printed at startup (`?key=`, also saved
  owner-only to `~/.clawdcursor/dashboard-url`). A bare `GET /` no longer hands the token to any local page.

### Changed
- **Bringing a window to the front waits for 3 seconds of quiet, not 1.** `window focus`, launching an app and the
  browser raise after `navigate` wait until the user has had no input for 3 s, so the user's next keys do not land in
  the agent's window during a short pause in their typing. After Stop, `navigate` no longer raises the browser. Linux,
  where idle time cannot be read, is unchanged.
- The skill says outright that with clawdcursor the agent can do anything the user asks on the computer, from start to
  finish; the user is needed only for a CAPTCHA, a 2FA code, a sign-in or a decision that is theirs.

### Fixed
- **A window the user brings forward is no longer taken as the agent's (#519).** For 5 s after an agent click, Return,
  shortcut, window focus or launch, any window in front was adopted as the agent's own, so a window the user clicked
  into could receive the agent's next keys. Another app's window is now adopted only when the agent's input brought it
  up: on Windows and macOS only with no input from the user since the agent's, on Linux only when the window is new.
  Otherwise the input is refused as "foreground changed" and nothing is sent.
- **`set_value` in Safari writes the named field (macOS).** WebKit applies a value set to the focused field, whatever
  element it is sent to, so a set could fill the wrong field and still report ✓. The named field now gets the focus
  first; when another text field keeps it, nothing is written, and a value that landed in another field is reported as
  a failure that names it.
- **The first `browser` read attaches to the agent's own browser (#532).** It answered NOT_CONNECTED while the agent's
  browser was already listening on its port. A read now makes one quiet attempt (3 s at most) on the agent's own port,
  never the user's, and NOT_CONNECTED's next step is `browser connect`, which needs no URL.
- **`browser navigate` waits for the page to settle and says where it landed (#514, #515).** It waits up to 3 s for the
  network to go quiet, so a single-page app has rendered before the next find or click. The title comes from the tab
  that was navigated, and a different final host is reported as "landed on …".
- **`browser read_text` reads what is shown (#512, #513).** With a selector it reads the first rendered match (a hidden
  one is reported as hidden); without one it never returns script, style or template text.
- **`computer zoom` refuses a region off the screenshot (#520).** It returned a blank 1x1 image and no error. An
  image-space region that misses the image is now refused with the image size, and one that sticks out is clipped.
  Screen-space regions are unchanged, since they can be on a second monitor.
- **Linux: a server started without `DISPLAY` stays up (#522).** It exited on the first screen call, which happened with
  the MCP SDK's default environment. It now picks the running X display owned by the user (or root), and with none the
  screen tools say how to set `DISPLAY`.
- **Two failures point to the right next step (#521).** `open_app` given a command line or a path is `INVALID_ARGS`
  with next `window open_file`, and a failed `accessibility focus` on an app is `ACTION_FAILED` with next
  `window focus`.
- **The system tray, Start and other taskbar flyouts can be driven on Windows (#489).** After the agent opened the tray
  overflow (the taskbar's "Show Hidden Icons"), every click and key was refused as "foreground changed", and
  `window focus` could not find the flyout by title, handle or process. A flyout of the desktop shell that came up with
  no input from the user since the agent's own is now the agent's window, and so is what an act in it opens (a tray
  icon's menu). `window focus` finds the window in front whatever kind it is, and keeps a flyout open instead of raising
  another window of the same process. After input from the user the refusal stands, and `window focus` on the flyout
  is the way back.
- **Taskbar buttons are found by name while a File Explorer window is open.** `find` and `invoke` with explorer's
  `processId` searched only the File Explorer window, so "Show Hidden Icons" was listed by `read_tree` and not found by
  name. The taskbar and an open flyout are now searched after that window, and a flyout opened by name stays
  open while the user is idle; while they type or click, their window is given back.
- **The macOS helper app quits when idle.** `ClawdCursorHost` (the 🐾 in the menu bar), started by `clawdcursor agent`,
  kept running after the agent exited, until `clawdcursor stop`. It now quits after 10 minutes with no request and
  starts again the next time it is needed. `clawdcursor stop` now quits it by its own bundle id
  (`com.clawdcursor.helper`); the old id never matched, so stop waited 3 s and then killed it.
  A helper started by 2.4.0 or earlier keeps running until it is quit or the Mac restarts; the idle quit applies from
  then on.

## [2.4.0] - 2026-12-03

### Security
- `cross-spawn` (a dependency of clipboardy and the MCP SDK) is updated to 6.0.10 / 7.1.2 for GHSA-ghv9-86vm-4v8m
  (command injection on Windows when spawning batch files).

### Changed
- **Agents finish the steps they used to leave for the user.** A new card in the skill, the server instructions, the `pause_for_user`
  description and llms.txt tell the agent to read its final reply before sending it: a step it leaves for the user on
  this computer (open, click, go to, install, restart, check that it works) is done with clawdcursor instead. The user
  keeps only what only they can do (a password, a 2FA code, a CAPTCHA, the system's admin prompt, a decision that is
  theirs), asked for with `pause_for_user` when the agent reaches it.
- When a step needs the user (macOS secure input, a dialog holding the keyboard, a locked screen), clawdcursor opens the pause card itself and returns the answer in the same result.
- When the agent goes quiet, the pill says it stopped and that its message is in the chat before it hides.
- The skill tells the calling agent to hand a multi-step screen task to a subagent with a precise goal and success
  criteria, and to take back only the result.
- The package depends on `playwright-core` instead of `playwright` (clawdcursor only attaches to a running browser; the
  test runner was never used) and publishes only the bundled CLI and the app-guide pack: 1.26 MB instead of 1.94 MB,
  41 files instead of 193.

### Fixed
- **Input works again after the app restarts.** When the app the agent worked in restarted (a reinstall or a crash) and
  came back under a new process, every click and key was refused as "foreground changed" until the server restarted.
  Input now goes to the same app under its new process once the old one has exited. Another app, or a second copy of the
  app while the first still runs, is still refused.
- **`window focus` by `processId` finds always-on-top and tool windows on Windows.** Such a window was missing from the
  accessibility tree's window list, so focusing it by pid failed with "Window not found".
- On Windows, an idle clawdcursor server stops its PowerShell helper after 10 minutes and starts it again on the next call
  (about a second), so open but unused sessions no longer hold 35–140 MB each.
- The Claude Code plugin starts the installed clawdcursor of its pinned version directly when one is present (global install
  or npx cache), instead of through npx, which kept 2–3 wrapper processes alive per session.
- **The agent's browser (its own profile, never yours) now closes when the session that opened it ends.** A later start
  closes one whose session ended without a clean shutdown. It used to stay open until closed by hand.
- The full-screen foreground glow stays up for 5 seconds after the last real input, instead of 1.5 seconds, and fades in and out (Windows and macOS), so a run that mixes background and foreground steps no longer flashes it on and off.
- A reply typed on the pause card always reaches the agent: on its next tool call if it was not waiting. On Windows and macOS, typed text is also no longer lost when Resume or a choice is clicked.
- **`browser` `page_context` shows what each form field holds (#500).** Text fields, selects, checkboxes, and editable
  elements list their value, selection or checked state (a long value is cut), and an invalid field its message; a password or card
  field says only `(filled)` or `(empty)`. An agent no longer reads a filled form as empty.

## [2.3.0] - 2026-11-20

### Security
- **Settings in the working directory could start a program and turn off clawdcursor's safeguards (GHSA-cx4w-xx82-f6f6,
  high).** A `.env` or `.clawdcursor-config.json` in the folder clawdcursor started in could name a program for the pill to
  start, record consent, hide the on-screen indicator, or turn guards off. Files in the working directory are no longer
  read. Affects 2.2.0 and earlier.

### Added
- **App guides are back.** 32 guides for desktop and web apps ship in the package. When an app opens, the agent gets its
  essential keys in one line; `system shortcuts_list` with `context` (and `query`) reads the whole guide.

### Changed
- **Confirm mode (`CLAWD_CONFIRM=1`) holds left clicks only.** A right or middle click opens a menu or a tab and is no
  longer held; on Linux a middle click can paste the selection. On macOS it also holds `mod+backspace` (Move to Trash).
- **`window list` shows open apps, not every window title.** It lists each app's process name and pid, with a window count
  when an app has several windows; the title, bounds and size appear only for windows clawdcursor opened or worked in, and for one app's windows when the
  call names it (`processName` or `processId`). A
  document's title can hold private text.
- **The pill says which mode the agent is in.** `running in background` (the amber outline round its window) or `requires
  foreground` (the full-screen amber glow while it uses the mouse and keyboard), then what it is doing: `requires
  foreground · Clicking in Paint`. In the code the two modes are now named `foreground` and `background`.
- **The pill keeps one small size, and its text is readable on Windows.** Text longer than "running in background" runs
  through it like a marquee; the "·" and "—" no longer show as box-drawing characters. While the agent waits (a wait, or an
  app it started that is still loading) the pill says "waiting" or "waiting for <app> to load". After foreground work it
  says "running in background" without the last foreground act. The pill no longer flashes an amber ring when it appears.
- **Only the window the agent works in now is outlined.** Its earlier windows no longer keep an outline each.
- **The agent's drawn pointer shows only for background work.** When it uses the real mouse, your own cursor moves and
  no second pointer follows it.
- **`smart_click` and `smart_type` find an element by name in the background first**, the way `invoke` does (a window
  message, then the element's own action with your window put back), instead of through the older accessibility path
  that could take the foreground and not give it back.
- **`smart_click` presses the only element that contains the name.** With exactly one element named like "What's New"
  for "New", it presses that one and says so; with several, it lists them as before.
- **Settings are no longer read from the working directory.** A `.env` file and a
  `.clawdcursor-config.json` there are ignored: use environment variables, flags or `~/.clawdcursor`. `CLAWD_DISABLE_VISION` now takes
  precedence over the config files.

### Fixed
- **macOS: a key press or typed text that fails is an error.** On the `smart_type`, `shortcuts_run` and `minimize_window` path it was logged and reported as done.
- **A read inside a `batch` comes back whole, and so does the step that stops it.** The stopping step ends with its `[failed · CODE · hint · next]` line, as a direct call would. `find` prints its coordinates note after the elements, not before. A batch longer than its step cap is refused before step 1, with the cap and the step count in the message.
- **Pictures, PDFs, text, audio and video downloaded in the agent's own browser land in your Downloads folder under their own names** (Windows, macOS, and Linux's own Downloads folder), and the next result says where. They went to a hidden temp folder with random names, where the agent could not find or use them. Other file types (programs, scripts, archives) stay there, and file names are made safe.
- **`browser type` with a trailing newline presses Enter** after typing (and says so), as `computer type` does; the newline is no longer typed into the field.
- **`browser type` into a wrapper element fills the input inside it** and reads that input back; when nothing editable has focus it fails instead of typing into whatever does.
- **`browser click` by text prefers an exact match**, then a prefix, then a partial one; it skips hidden and disabled elements, says which element it clicked, and fails with a short list when several partial matches tie.
- **A selector that matches nothing is an error** for `browser read` and `cdp_read_text`, not text returned as page content.
- **`browser connect` takes `port`** and attaches to the browser already on that port (what `relaunch_with_cdp` asks for), launching nothing in its place.
- **`type` says ✓ only when the field holds exactly what was typed.** A field that holds more, such as "2680" after typing "80" onto a "26" that was not selected, now reports what it holds and is no longer confirmed.
- **A tree read or an invoke that timed out is reported as a timeout**, not as an empty window ("app may be custom-canvas",
  with advice to take a screenshot) or an element that was not found. Windows and Linux.
- **`window` close, minimize and focus act on one window and name it.** Every field given must match (`processName` and
  `title` together pick the dialog, not the first window of that app); two or more matches are listed and nothing is done; a
  `pid` with a `title` that matches none of its windows is "not found". `close` waits a second and says whether the window
  closed or is still open (it may be asking to save). On Linux a close goes by window id, not by title text.
- **`click` honours `button:"middle"` and `count:3`**, and refuses a button or count it cannot send instead of left-clicking once.
- **`key "ctrl + s"` presses Ctrl+S**, and a trailing `+` is the plus key (`ctrl++`), instead of tapping Ctrl and typing "+s".
- **A bridge command that timed out never runs afterwards**, and its time limit starts when it is sent, not when it is queued, so
  a retry no longer acts twice.
- **Linux: a failed key press is an error**, and the keys are released either way, so a failure no longer leaves Ctrl held. On
  Wayland with no input tool (`ydotool`, `wtype`), clicking and typing say so instead of reporting done.
- **`invoke` with `automationId` looks the element up by that id** (Windows, macOS), not as a name that never matched.
- **`open_file` on a path that does not exist fails** instead of saying `Opened`.
- **The granular `minimize_window` really minimizes**, as `minimize_window_to_taskbar` does; it used to press Win+Down, which
  restored a maximized window.
- **Hints name a tool and its action in words** ("the browser tool, action page_context"), not as call-shaped text such as `browser {"action":"page_context"}`: a host prefixes the tool names, so the bare name was not a tool it had. On the granular surface they name the granular tool.
- **`within` reaches another top-level window of the same app**, such as a browser's "Restore pages?" bubble, when it matches that window's title (Windows).
- **When a typed submit is held and the focus is not on a text field, the result says where the focus is** ("the focus is on Pane 'Profiles', not a text field") instead of blaming an autocomplete suggestion.
- **The setup and doctor hints tell users to register `clawdcursor mcp --compact`.**
- **Unticking "Allow clawdcursor to control this computer" in the Claude Desktop extension now withdraws consent.** The host
  sends `CLAWDCURSOR_CONSENT=false` (or `0`), which removes the recorded consent for that copy; an unset variable changes
  nothing.
- **A dialog the agent's own action opened is no longer refused as a window switch.** After an action such as "Attach files" opens the app's own Open dialog, input goes to that dialog and the outline follows it, also when the app draws the dialog in another of its processes (Edge) and you have not touched the mouse or keyboard since; a different app in front is still refused.
- **A takeover no longer says "paused by the user" when they did not press Pause.** While the user is using the computer, a step that needs the keyboard, the mouse or its window in front replies "the user is using the computer" (code `USER_ACTIVE`). The pill's Pause keeps `PAUSED`, and a pause card waiting for an answer is now `PAUSE_PENDING`.
- **While the agent works in the background, you can use your computer and it keeps working.** A step that needs the keyboard, the mouse or its window in front is not sent while you use them; it answers at once, and the agent goes on by name in the background and tries that step again once you have been idle for 1 s. No wait, no "Paused — your turn" and no Resume click. Only the pill's Pause holds the agent until Resume. Your own click on Resume (the pill, a pause card, after a Stop) never counts as using the computer.
- **A hold no longer outlives the session that made it.** A hold whose process has exited is ignored and removed, so a new session does not start paused.
- **`clawdcursor resume` clears a hold**, not only a stop.
- **A pause card is withdrawn when the session that asked for it ends.** A card shown by another clawdcursor process now blocks input and window changes only; reading the screen still works.
- The server instructions say what a waiting reply means: call the same step again, and do not retry a Stop.

## [2.2.0] - 2026-11-18

### Added
- **`clawdcursor task` prints how the run acted**, as a dim line after the run log: `how it acted: N by name or label · M by
  coordinates · S screenshots` (`smart_click` counts as by name or label). `clawdcursor logs --run` shows it in its header,
  and the run log's `end` line carries the same three counts.

### Changed
- **An invoke by a name the accessibility tree does not have presses the matching visible label itself** (OCR, no
  screenshot), as `smart_click` does, instead of failing; it says so in the result. The same when every element it
  matched only contains the name ("New to NX?" for "New"). Not with `within`. An ambiguous invoke's next step names the
  element (controlType, within) instead of a coordinate click.
- **`clawdcursor task` reports tokens (and cost when the runner gives it).** A run ends with one more line, for example
  `tokens: 146 in · 24,343 out · 5,123,771 cached · $1.11`, and the same numbers are in the run log's `end` record and
  at the top of `clawdcursor logs --run`. Claude Code reports tokens and a cost; Codex and the API runners report
  tokens only (the cost is left out, not guessed). A run that reported nothing prints no line.
- **A host app can draw the pill itself.** With `CLAWD_PILL_CMD` (a JSON array: the command and its arguments),
  clawdcursor starts that command in place of its own pill, with the same arguments, environment and stdin/stdout lines;
  if it cannot start, the built-in pill is used. `CLAWD_OWN_UI_PIDS` (comma-separated pids) names the host's processes
  whose windows are clawdcursor's own controls, never a target. The outline stays built-in. With neither set, nothing
  changes. The line protocol is in [docs/pill-host.md](docs/pill-host.md).
- **The agent works in its own window while the user keeps theirs (Windows)** (#453). An act that cannot be done by
  name in the background goes through one ladder: a window message to the agent's window (`WM_SETTEXT` / `WM_CHAR` /
  `BM_CLICK`, focus not moved), then a short foreground burst only while the user is idle (their window and cursor
  put back after), then `pause_for_user`. A by-name act on the browser clawdcursor drives over CDP is a page act. In a
  two-agent live run the agent made 0 focus steals and 0 screenshots while the user worked in another app.
- **The on-screen indicator shows what the agent is doing, on Windows and macOS** (#453). Background work: an amber
  outline round the agent's own windows only, and a small pixel-arrow ghost where it acts (never like the user's
  cursor). Input to the foreground: the full-screen amber edge glow. A step for the user (`pause_for_user`): the
  full-screen blue pulsing glow and the card, never an outline. Verified live on macOS (7/7 checks, one per state).
- **A Pause button on the pill** (Windows, macOS; #453). Every act of the agent's waits, background ones included,
  until Resume on the pill; Resume continues without a chat step. A Pause in one clawdcursor process holds the others
  too, as Stop does. The pill's orb shows it: it stops, in grey, while it is the user's turn, and the card that waits for
  the user shows the orb's blue "listening" wave (Thinking Orbs' own states).
- **`compile_ui` element refs work in a window the user is not in** (#453): a ref into a background window acts by name
  in that window's process instead of failing with STALE_REF; one with no unique name there is refused, since a click
  at its bounds would land on the user's window.
- **`system ocr` with `processId` reads that app's window by itself, even behind other windows.** It reads the
  process's largest window, not minimized, from the window's own pixels, so the text of the windows on top of it is not
  in the read. Nothing is raised or focused. Windows draws it with `PrintWindow` (at the window's own DPI, after
  checking that the app responds); macOS captures it with the screenshot helper's single-window mode (ScreenCaptureKit),
  found by its window number, so the signed helper app is unchanged. The rows say where the text is on screen; a click
  there goes to whatever is on top, so the reply says to focus the window first or act by name. Linux cannot draw a
  covered window by itself: there the call reads nothing and says how to read the window (focus it, then
  `scope:"window"`).
- **The agent never types or moves the mouse while the user's hands are on it** (Windows, macOS; #453). Every real
  input (keys, typing, clicks, drags, pointer moves, bringing a window to the front, launching an app) waits until the
  user has been idle 1 s; background acts (by name, window messages, page acts) do not wait. If the user takes over,
  nothing more is sent; after 5 s it carries on if they are idle, else it waits for Resume on the pill. A call that
  waits returns within one tool call's budget (under 60 s) with `PAUSED` "paused by the user ... call the same step
  again": an agent re-calls the step and does not give up. Linux cannot read idle time, so nothing waits there.
- **Canvas and CAD apps are told to press labelled controls by label, not by pixel.** `read_tree` says so after an
  opaque area, and also for a window whose toolbars are only named panes (a CAD ribbon). The server instructions and the
  canvas hint keep the screenshot for picks inside the drawn area, and after three clicks by coordinates with none by
  name, one note says a visible label is pressed with `smart_click`.
- **A refused act in the wrong foreground window says to focus yours and send the same call again**, with no screenshot.
- **Agents are told they can do any task on the screen, and to use clawdcursor without being asked.** The skill, the
  server instructions, `llms.txt` and the plugin listing now lead with five rules: you can open and operate any app, see
  the screen, and you should not ask the user to do a step you can do or say you can't reach their desktop. They no
  longer open with "FALLBACK ONLY": an API, CLI or file edit that does the same job is still preferred as cheaper, but a
  task is never declined for lack of one. The blanket "ask before email, banking, messaging or password managers" rule
  is gone (the user's request is the permission); asking first before an irreversible action the user did not ask for
  stays.
- **The skill says what to do when a task is beyond the agent:** hand it to a stronger model from the same provider
  (a Sonnet or Opus subagent) or raise the reasoning effort, instead of giving up or asking the user; a sign-in or
  a step only the user can take is still `pause_for_user`. Easy desktop work can run on a cheaper subagent.
- **The API runner caches its prompt and defaults to Claude Haiku 5.5.** `--with anthropic` marks its system prompt, tool
  list and newest message for the API's prompt cache, so a long run re-reads its first turns at a fraction of the
  input price. Without `--model` (or a model set by `doctor --setup`) it now starts on the cheapest model,
  `claude-haiku-5-5`, instead of `claude-opus-5-5`.
- **The HTTP daemon answers only to `Host: 127.0.0.1:<port>` or `localhost:<port>`**; any other Host header gets 403.
  A page whose DNS name was rebound to 127.0.0.1 could load the dashboard and read the pause message. An SSH tunnel to
  the daemon must use the daemon's own port on the local end (`ssh -L 3847:127.0.0.1:3847 ...`).

### Fixed
- **The window outline never appeared on macOS** (#453): a macOS window's handle is its process id, and the drawer
  looked for a window with that number. **Nor in background-only work on any OS**: an agent that never touched the
  window in front got no frame.
- **A field or button scrolled out of view at the end of a long page (macOS).** Chrome gives such an element a frame of
  height 0 at the window's bottom edge, and three tools mishandled it (Mac benchmark, `web-long-read`):
  - `find` listed that frame as a position. It now says `(offscreen)`, as on Windows and Linux, and `smart_click` no
    longer clicks the window's edge for it.
  - `find_field` / `find_button` answered `none` with no candidates. A match out of view is now named, with the call that
    reaches it by name, `set_value` or `invoke`, which work without scrolling.
  - `smart_type` focused the field by name, the page kept the focus, and the reply said the text went into the field.
    When the page keeps the focus, nothing is typed, and the reply points to `set_value` by name.
- **`smart_click` never clicks in another app's window.** It kept an OCR match inside the target window's rectangle only,
  so a system dialog on top of the window (macOS "Accessibility Access") was clicked when its text matched the label.
  The window at the click point is now asked first (macOS `ax-helper window-at`, an accessibility hit test that skips
  click-through overlays such as the Dock's; Windows `window-at-point`): if it belongs to another process than the target, nothing is clicked and the result is a refusal naming that window. Also
  for the accessibility-bounds click, and a call without `processId` now refuses before the click instead of warning
  after it. Where the platform cannot say (Linux), it clicks as before.
- **No false "FOCUS NOT CONFIRMED" after a click on macOS.** The app in front changing is the click working when that app
  owns the clicked point (it was activated by the click); the warning now appears only when it does not, and on macOS
  it says "another app is now in front: <name>; check before typing" without the Windows foreground-lock wording.
- **`pause_for_user` documents `done_when`.** The tool description and the parameter now list each type's fields
  (`element_exists {name}`, `ocr_contains {value}`, ...) and say it must be false now and must not be text the pause
  card itself shows (your message, Resume / End task).
- **`find`, `invoke` and `smart_click` by name find controls in Electron apps on macOS.** Only `read_tree` woke an
  Electron / Chromium app's accessibility tree, so a search by name saw a thin tree and missed. The wake is now sent
  once per process before the first by-name search. A miss in `find` / `invoke` also says when another app's window
  (a system dialog) is on top of the window searched, with the `processId` to read it.
- **`CLAWD_BANNER_POS=bottom` moves the pill and the pause card to the bottom centre on macOS** (default `top`),
  for a Mac whose notch sits under them.
- **Dragging on macOS is a drag.** `mouse_down` then `mouse_move`, `mouse_drag_stepped` and `drag` with a `path`
  jumped from point to point; while a button is held each move now steps at most 18 px every 10 ms, and
  `mouse_down` waits 80 ms before the first move, as the plain `drag` always did.
- **Typing through the clipboard no longer loses an image or a file on it (macOS).** A paste saved the clipboard as
  text only, so non-text data on it was replaced. The pasteboard types are read first: with non-text data, printable
  ASCII up to 1000 characters is typed as keys, anything else is refused (`CLIPBOARD_HELD`, nothing typed). A paste
  that put the clipboard back says so: `Typed N chars (paste, clipboard restored)`.
- **OCR works on a Mac where node has no Screen Recording permission.** OCR grabbed the screen with nut-js inside node,
  so it failed with "Failed to capture screen" while `computer screenshot` worked: screenshots go through the bundled
  screenshot helper, which holds its own grant. OCR (`system ocr`, `smart_click` / `smart_read` by visible text, and an
  `invoke` that falls back to the visible label) now captures through the helper too, and uses nut-js only when no helper
  is built.
- **A screen read limited to one window by an argument it does not take reads nothing.** `system ocr` with `processId`
  read the whole screen, other apps' windows included, and only then warned that it had ignored `processId`. A read of
  screen content (`ocr`, `copy_all_text`, `screenshot`, `find_button`, …) given `processId`, `processName`, `title` or
  `windowId` that it cannot honour is now refused before it reads, with the call that reads that one window: focus it,
  then `ocr` with `scope:"window"`. Other calls still run and warn as before. Over MCP this needed one more fix: the
  SDK validates a call with zod, which dropped every argument a compound tool's schema does not list before the tool
  saw it, so neither the refusal nor the "ignored an argument" warning ever ran there. Those arguments now reach the
  compound tools (never a granular one).
- **An agent waits for the user instead of giving up.** `pause_for_user` answers `{status:"waiting"}` every 50 s while
  the prompt is up. That reply said only "re-call", so an agent counted three of them as unanswered and ended the task
  while the user was still filling in a sign-up form. It now says that a sign-up, a payment form or an emailed code can
  take several minutes, that waiting is not a refusal, and that only the user ends the pause (Resume or End task); it
  also gives `waitedSec`, the time since the prompt came up.
- **`accessibility read_tree` / `read_screen` on the browser clawdcursor drives over CDP points at the browser tools**
  (#235). The hint after a thin read (and after a full read of that browser) now leads with `browser page_context` /
  `read_text` / `click`, as `find` already did; the 1.x fix had gone into a copy of `read_tree` that no longer ran.
- **`logs_recent` works over stdio.** It returned an empty list there; it now returns the log of the clawdcursor server
  it is called on, stdio or HTTP, and its description says so.
- **`open_file` and `open_uri` errors name a real tool.** "Verify with list_windows" named a tool on neither surface;
  they now say `get_windows` (`window {"action":"list"}` on the compact surface).
- **A batch step with a precondition is checked again after it.** The screen-binding, Stop and own-UI checks ran before
  the precondition, which can take seconds; a dialog that opened meanwhile went unseen, so an image-space click could
  land on a screen that had changed. The checks now run again once the precondition passes, and can refuse the step.
- **OCR never returns the screen from before an act.** The shared OCR cache is emptied by every call that acts, also
  when it sends no input (`open_url` / `open_file` / `open_uri`, `open_app`'s fallbacks, `relaunch_with_cdp`,
  `navigate`), when the act failed, and on `browser connect`; a read that was in flight when an act landed no longer
  caches its result.
- **The dashboard reads its log panel from a new `GET /logs`** (token, localhost only) instead of calling the
  `logs_recent` tool. Its polling no longer creates sessions or `tool.done` lines (an open dashboard had become the
  newest session `clawdcursor report` picked), and the panel works on a `--compact` daemon.
- **The daemon reports servers that died without a clean exit**, as a later `clawdcursor mcp` start already did.
- **`clawdcursor uninstall` stops the daemon on the port it recorded** (not a fixed 3847), **and removes the skill
  registrations from every host it wrote them to** (`~/.claude/skills`, `~/.cursor/skills`, ...), only what it wrote:
  a link to a clawdcursor package, or a folder holding just the copied SKILL.md. A user's own folder is left.
- **Linux X11: `super_l`, `command_l` and `windows` are Super**, as on Wayland; `super_l` and `command_l` were
  "Unknown key", and `windows` worked only as a key on its own, not in a combo.
- **`session_report` is allowed while a pause waits and while the user has stopped clawdcursor**, as `system report`
  already was; the granular name was refused.
- **`--debug` help says "No effect"** (like `--no-llm`): nothing reads it, and it said it saved screenshots. The
  `start` / `serve` deprecation warnings no longer say "Removed in v0.10"; both still work as aliases of `agent`.

### Internal
- **The code is untangled** (no change to the tools agents see: `initialize` and `tools/list` are byte-identical on
  Windows, macOS and Linux, apart from the `logs_recent` description above). src/ without tests is 34,116 lines, down
  from 39,559 (-14 %). Each list that had copies is written once: result codes (also read by the telemetry Worker),
  key and modifier names, the OCR engine (one per process, was 8 with their own caches), the expect check, the guard
  chain the MCP server and batch steps run, the projected tools' names, the HTTP routes and auth, the daemon lock, the
  sleep helper and the points-to-pixels rule. The compact route table is its own file, and a test ties the acting
  calls to it. Import graph: static cycles 4 (11 files) -> 1 (3 files); imports against the layer order
  (platform < core < tools < surface) 47 -> 23; core -> tools 14 -> 1 (a type). 3,724 tests, none failing.

## [2.1.0] - 2026-11-16

### Added
- **`clawdcursor agent` shows a live log of every action.** In a terminal, one line per action from any clawdcursor on
  the computer: the one Claude started, `clawdcursor task` runs, the daemon's own. Only in a terminal; a service or a
  pipe gets nothing extra. `clawdcursor --help` now starts with the three commands to begin with: `doctor`, `agent`
  and `task`. The day log gains a `pause.start` line (no message text) so the live log can say "waiting for you".
- **Anonymous error reports are on by default. Turn them off with `clawdcursor optout`** (#404, #416). So that bugs get
  found without anyone filing a report, clawdcursor sends a small anonymous report when it fails, runs slowly or
  crashes. It says so in one line on stderr the first time one is queued. Details are in `docs/telemetry.md`.
  - **What is sent:** a random install id (made on your machine, not from your hardware or accounts), the clawdcursor
    version and the OS family on every report. Then, by kind:
    - at start: OS version, CPU architecture, Node major version, the host app (from a fixed list, else `other`) and
      whether the compact or granular tools are in use;
    - a failed, timed-out or empty call: the tool and action name, the result code, how long it took, and whether the
      app was a browser, Electron or native (never which app);
    - a call that took over 10 s of clawdcursor's own work: the tool and action, the time, and its slow internal steps
      by helper-program name. Time spent waiting on you (`pause_for_user`, confirm mode, `wait`, `wait_for_element`) is
      not counted, and a find that found nothing is not a failure;
    - an exit during a call, or a crash: the reason, the call that was cut off, the error class and code, and
      clawdcursor's own `file:line` frames.
  - **What is never sent:** error messages, typed text, clipboard contents, screen or OCR text, screenshots, window
    titles, app names, URLs, element names, file paths outside clawdcursor, user names, emails or IP addresses. The
    server that receives reports does not read or store your IP address, drops anything not on its fixed lists, and
    deletes reports after 90 days. At most 200 reports leave a process per day.
  - **Off:** `clawdcursor optout` (`clawdcursor optin` turns it back on), or your agent calls `system
    {"action":"telemetry_optout"}` (an agent can turn reports off, never on), or `CLAWD_TELEMETRY=0` or `DO_NOT_TRACK=1`
    in the environment. They are always off in CI, in test runs and in benchmark runs. `clawdcursor telemetry` shows the
    status and every field. The choice is kept in `~/.clawdcursor/telemetry.json`. Opting out drops anything queued.
  - A report that cannot be sent at exit is kept in `~/.clawdcursor/telemetry-spool.jsonl` and sent at the next start.
- **Opt-in confirm mode: the pause card asks before Send, Delete, Pay or Close** (#402). Off by default. Set
  `CLAWD_CONFIRM=1` in the server's environment, or switch on "Ask before Send / Delete / Pay / Close" when installing
  the Claude Desktop extension. Then a click, double-click or accessibility press on an element named Send, Delete,
  Remove, Pay, Buy, Submit, Close or Discard, a browser click on one, closing a window, and the keys `alt+f4`,
  `mod+w`, `mod+q`, `mod+enter` and `shift+delete` are held, and the pause card names the act and the window.
  - Only your click on Resume on the pill lets it through. `clawdcursor resume`, `POST /resume`, End task, a typed
    reply, an agent's `resume_task`, `done_when` and a timeout do not; the call returns `not confirmed` (`NOT_CONFIRMED`).
    A held call waits up to 45 s.
  - Limits: button names are matched in English only. Some coordinate clicks are not held (a menu that opens as its own
    popup, a window not in front, a target with no readable name, any coordinate click on Linux without AT-SPI), and
    neither is a press made from `mouse_down` + `mouse_up`, page scripts (`evaluate`), or Return alone. `SECURITY.md`
    lists them.
- **`clawdcursor update`** (#407). Installs the latest version when clawdcursor was installed with `npm install -g`, and
  prints `vOLD -> vNEW` and a reminder to restart your MCP host. It lists other copies that are now behind (a Claude
  Desktop extension, a Claude Code plugin) with the fix for each. For any other install (npx, a source checkout, the
  Desktop extension, pnpm or yarn) it changes nothing, says what to run instead and exits 1. If npm fails it says nothing
  was elevated and, on macOS and Linux, prints the `sudo` command for you to run yourself.
- **Screenshots can be smaller, say what they cost, and a click can follow a path** (#405). `screenshot` and
  `screenshot_region` take `max_edge` (64-1280, default unchanged), and every screenshot reply now says its size, such
  as `640x400px, about 340 image tokens`. `computer click` takes `path` (up to 100 points) and `interval_ms` (default
  100), so a pen stroke is one call; Stop refuses the next point. `batch` returns the image from its last step that made
  one, so "act several times, then look once" is one call.
- **Help is shown when there is no tree to read** (#405). `read_tree` and `find` lines show an element's tooltip as
  `help="..."` (Windows, macOS and Linux). `read_tree` adds an `Opaque area` line where a large part of a window (a
  canvas) has nothing readable in it, and after an empty read the next screenshot gets advice for drawing surfaces
  instead of the generic hint; the screenshot-count nudge now shows once per run of screenshots. `SKILL.md` gains a
  "Draw on a canvas" pattern.
- **The `browser` tool reaches into iframes** (#403). A by-name click, type, select or wait that finds nothing on the
  page now looks in the page's visible iframes. The page always wins over an iframe, and same-origin iframes are searched
  automatically.
  - A cross-origin iframe (an ad, a third-party widget) is acted in only when you name it with the new `frame` argument
    (a URL or origin substring) on `click`, `type`, `select_option`, `wait_for`, `read_text` and `page_context`.
    Otherwise nothing is done and the result is `refused - CROSS_ORIGIN_FRAME`, naming the origin.
  - `read_text` adds each same-origin iframe's text after the page's (1,500 characters each) and lists cross-origin ones
    without reading them. `page_context` lists iframe controls (at most 60). Frames are named by origin, not full URL.
  - Hidden and zero-size iframes are skipped, and an iframe that does not answer within 1.5 s is skipped, so one cannot
    hang a call. A miss now says how many iframes were searched.
- **`copy_all_text` pages and searches long text** (#422). A result is cut at 20,000 characters at a line break and says
  how much was shown and the next call (`offset:N`). New `find:"<text>"` returns only the matching lines with two lines
  around each (20 matches at most), so one value in a long page takes two calls or fewer. `accessibility find` also takes
  `offset` now; before, it ignored it and returned the first 20 again.
- **Testing clawdcursor on its own: `clawdcursor task`, `clawdcursor logs` and `clawdcursor doctor --setup`.** For
  developers who want to see an agent work with clawdcursor as its only tool. Two optional add-ons, downloaded from npm
  on first use and only after asking: `clawdcursor-agent` and `clawdcursor-doctor`, installed into
  `~/.clawdcursor/addons` at clawdcursor's own version (a different version is offered as an update). With no terminal,
  the exact install command is printed and nothing is downloaded; `--yes` installs without asking.
  - `clawdcursor task "<task>"` runs your installed Claude Code or Codex on your own sign-in (no API key), with this
    clawdcursor as its only MCP server and none of its built-in tools, settings or plugins. It prints each tool call and
    its result, ends on the agent's PASS/FAIL line (exit 0 / 1, 130 on Ctrl-C) and keeps the run in
    `~/.clawdcursor/runs/`. `--with anthropic` and `--with openai-compatible` (OpenAI, Ollama, LM Studio, OpenRouter)
    are there for API keys.
  - `clawdcursor logs` shows the day log readably: tool calls with outcome, result code and step timings, and stop,
    pause, refusals and server start and exit. `-f`, `--session <id|last>`, `--tool`, `--errors`, `--since 10m`;
    `--run last` puts a `task` run and its clawdcursor session on one timeline.
  - `clawdcursor doctor` keeps its checks and, in a terminal, offers to set up the test agent at the end;
    `doctor --setup` goes straight there: it finds Claude Code and Codex and their sign-in, picks the default runner and
    model, can add an API runner (the key stored readable only by you, or the name of its variable), and makes a test
    call that only reads the system time.
  - The day log's lines now carry the `pid` of the server that wrote them, and a session file's header carries the
    `task` run that started its server, so `logs --session` and `logs --run` can tell servers apart.
- **The pill has a thinking orb** (#392). While the agent works, the running pill shows the "working" Thinking Orb
  (particles on tilted orbits, in amber) in place of the blinking dot, on Windows and macOS; the Linux pill keeps its
  dot. It is redrawn about 10 times a second, and does not move where the system is set to reduce motion (Windows
  "Animation effects" off, macOS Reduce Motion).
  - The outline is 2.0.0's: a thin amber line around the window the agent is working in, blue while it waits for
    you, moving with the agent from window to window.
  - **Credit:** the orb follows **Thinking Orbs** by Jakub Antalik
    ([github.com/Jakubantalik/Libraries.dev](https://github.com/Jakubantalik/Libraries.dev), `packages/thinking-orbs`),
    MIT License, Copyright (c) 2026 Jakub Antalik, redrawn natively (WinForms on Windows, AppKit on macOS). The MIT
    notice is in `scripts/banner.ps1`.

### Fixed
- **The outline is not drawn around a window nobody can see.** On Windows, a window Windows reports as hidden or
  cloaked could be the one in front with nothing on screen, and the outline framed empty space. On macOS, an app's
  see-through window or a sliver under 40 pt is passed over for its next window.
- **A pause after the agent has been idle for 30 s still outlines its window in blue.** The card named the app, but the
  outline had forgotten the window and drew nothing.
- **clawdcursor no longer selects a whole page or document.** Select-all over a web page turned the page blue on
  screen, and on macOS a typed reply replaced a whole TextEdit document.
  - `copy_all_text` reads only through accessibility (the document's text, or the tree's names), and never presses
    select-all + copy. A browser page that reads empty the first time is read once more, and on macOS the first read
    waits for the accessibility helper's build.
  - `smart_type` with a target selects the old text only inside a one-line field. A document, web page or text area
    keeps its text, and the new text goes in at the cursor, unless `mode:"replace"` is passed. The result says which.
  - `set_field_value` by a ref's bounds types nothing when the click left the focus on the page or a list, and says so.
  - The key-press examples and the skill's copy pattern no longer show `mod+a` / `mod+c`.
- **macOS: the first pause after an install or upgrade reaches the user.** `pause_for_user` and confirm mode said "no
  on-screen prompt is available" while the overlay was still compiling. They now wait for that compile, and fail only
  if it fails. A compile cut short by an exiting run no longer leaves its temp file behind.
- **macOS: the pause card's answer box takes typing with any app in front** (#434). With the Claude app in front, a
  click into the box often did nothing (no focus ring, the keys went nowhere), so the agent waited out the whole pause.
  The card refused the keyboard at the moment macOS handled the click; now the first click into the box takes it,
  every time, and Send or Esc hands it back to your app. Esc in "Something else" now gives the keyboard back too.
- **`batch` accepts steps named the way the host shows the tool** (#434). A step named `mcp__clawdcursor__accessibility`
  (or `mcp__plugin_clawdcursor_clawdcursor__…`) stopped the batch with "unknown tool". Only a clawdcursor server's
  prefix is accepted, so another server's `computer` never runs as clawdcursor's.
- **`clawdcursor doctor` returns to the prompt.** After "All systems go!" it never exited: the accessibility bridge it
  started kept the process alive (2.0.0 too).
- **Windows: `open_app` starts apps directly again, not through the Start menu (10–12 s per launch).** The PowerShell that runs
  `Start-Process` was spawned detached, and a detached PowerShell exits 0 without starting anything. Every alias launch
  (Paint, Character Map, the Snipping Tool, ...) waited 4 s for a window, then fell back to the Start menu: Escape, Win,
  the app's name, Enter, typed on your desktop. The launcher PowerShell and the `explorer.exe shell:AppsFolder` spawns
  are now attached (still hidden, no pipes, and the app keeps running after clawdcursor exits). The same applies to the
  `ms-settings:`-style URI dispatch and `relaunch_with_cdp`.
  - The Start-menu fallback is no longer hidden. Each key and the typing are steps in the call's step log
    (`start-menu key Escape`, `start-menu key Super`, `start-menu type-text`, `start-menu key Return`), along with the
    route that produced the window (`launch uwp`, `launch start-process`, `launch start-menu`,
    `launch already-running`). The typed text is not logged. When the fallback ran, `open_app` says so:
    `(opened through the Start menu after Start-Process showed no window in 4 s)`.
- **Linux: password field values stay out of tree reads**, as on Windows and macOS. An AT-SPI `password text` element now
  returns no value or text in `read_tree`, `find`, the focused element and page text. A screenshot or OCR can still show
  whatever is visible on screen.
- **`clawdcursor stop` and `uninstall` never signal a process they can't prove is clawdcursor.** They used to signal
  whatever pid a lock file named, and lock files go stale while pids get reused (often on Windows), so an unrelated app
  could be killed. Now a pid is signalled only when its lock is complete and the live process started when the lock
  says; any other lock (stale, reused pid, old bare-number format) is deleted and nothing is signalled. A daemon that
  does not answer `/stop` is no longer killed by whoever holds its port unless its lock proves it is clawdcursor. A
  daemon stopped from the dashboard or `POST /stop` now removes its lock file, like Ctrl+C does.
- **Windows: `open_file` on a folder and `open_app "File Explorer"` open a File Explorer window again.** The
  PowerShell that runs `Start-Process` was started detached, and Explorer opens no folder window for a detached
  launcher, so both reported that no window appeared (and none did). That PowerShell is no longer detached; it exits
  as soon as `Start-Process` returns, and the app it starts still stays open after clawdcursor exits. The same applies
  to `open_uri` and the Electron debug relaunch.
- **`open_app "File Explorer"` no longer says it was "handed off to the running explorer.exe"** when nothing opened.
  explorer.exe is also the desktop shell (taskbar, desktop) and is always running, so it was claimed as the app, and
  the agent was told to wait for a window that would never come. The shell's process no longer counts as a launched
  or already-running app. File Explorer is now started as `explorer.exe`, not by its display name.
- **Replies say what actually changed.** (#406, #397)
  - `computer type`, `smart_type`, browser `type` and browser `select_option` read the field back. A browser type ends
    `[confirmed]` or fails with `READBACK_MISMATCH` (a page script rewrote or cleared it); a select is confirmed only when
    the chosen option's label or value is the one asked for. A field that reads back empty is reported as a success that
    is NOT verified, with a warning, not as a plain success. Password inputs are never read back.
  - `select` on a Windows list box now tells the app about the pick (the highlight moved but the app never heard, which
    showed up as `ok` with the app's state unchanged). If the shown value still differs it types the option and reads
    again, and it never presses Enter. The result is confirmed, NOT verified or a failure that quotes what the control
    shows, on every OS.
  - `set_value` without a settable value types only after checking the field has focus, says why a retry was skipped,
    and clears a Windows field with select-all + Delete, confirmed when it reads back empty.
  - Clicks, drags and batches end with an effect line (`effect: window same`, or which other window or app is in
    front). The "focus not confirmed" warning now fires only when activation failed or another app is in front, not when
    a tab switch or a closing dialog changes the title, and it no longer says "Windows foreground-lock" on Linux.
  - The session log names the app for browser acts and for by-name acts on a background window.
- **A Microsoft Store app is named as itself, not "Application Frame Host"** (#395, #406). The pill ("Clicking in
  Application Frame Host"), the session log and the window effect now name the app the frame hosts, such as Calculator.
- **One rule decides which element a name means, on every OS** (#408). Visible beats hidden; an exact name beats a name
  that starts with it, which beats one that only contains it; a control beats its label; a focused dialog beats the
  window behind it.
  - A match that only contains the name ("What's New" for "New") is no longer pressed, even when it is the only one. It
    comes back as AMBIGUOUS (`inexact`) and the agent calls again with the full name. This holds for Windows, Linux and
    macOS with the Swift helper; macOS without the helper (the JXA fallback) is not changed.
  - A tie lists each candidate with its window, dialog or document. `invoke` and `smart_click` take `within` to pick one
    by that container's name (macOS without the Swift helper refuses `within`; `smart_click` with `within` uses
    accessibility only).
  - The success line names the element that was pressed, for example `Clicked [Button] "Request tasks" (its name starts
    with "Request")`.
  - A minimized window's candidates say `minimized` instead of showing -32000 positions, and a name-only hidden link in
    one is not pressed.
  - On Windows, `find` reads the value of a spin box, and `read_tree` lists an app's own controls before an embedded web
    view's text (a web view over 20 elements in an app with at least 20 controls of its own becomes one line;
    `read_screen` with `offset` lists it).
  - Linux: an element inside a page's modal dialog beats one behind it.
- **Stop covers relative mouse moves** (#426). A relative pointer move still went out after you pressed Stop. Every
  pointer method is now stop-checked (except the release of a held button), and `smart_type`'s browser fallback goes
  through the same guard and no longer swallows a refusal.
- **The dashboard works when clawdcursor runs on a port other than 3847** (#426). Its Resume, End and kill-switch
  buttons got a 403 because the allowed origin was fixed to `:3847`; it is now the port the request came in on.
- **`expect` and `verify` `file_changed_since_start` work over MCP** (#426). They always answered "no task-start
  timestamp". The start is now when your agent's MCP session began, and the `verify` description says "since your MCP
  session started".
- **Typed text and values no longer travel in command-line arguments** (#427). Any program on the computer can read
  arguments while a child runs, and a `set_value` into a password field put the password there. On Linux the AT-SPI
  bridge (names, values, `within`, window title), Wayland typing (`ydotool`, `wtype`) and the macOS `osascript`
  fallback now get them on stdin. Windows already did.
- **Honest keys on Wayland and macOS** (#427). On Wayland with only `wtype`, `key_down` and `key_up` now fail, saying
  `ydotool` is needed, instead of reporting success while holding nothing. An unknown modifier is refused before
  anything is pressed (`Unknown modifier: "x"`), where a dropped modifier turned `opt+x` into a plain `x`; the macOS
  keyboard path also refuses an unknown key name.
- **Windows: `find` by `automationId` finds ids beyond the first 20 elements; a role filter on the accessibility bridge
  now works; and `window` by title matches Edge** (#427). The role filter used to be dropped silently, and Edge's title,
  which has a zero-width space or NBSP in it, never matched.
- **`screenshot` with a `region` crops on macOS and Linux** (#427). It returned the whole screen there; only Windows
  cropped.
- **The `browser` tool in attach-only mode waits and says why it failed** (#403). With `CLAWD_AGENT_CDP_OFF=1` it
  tried your browser's debug port once, so a browser started a few seconds earlier was missed. It now waits up to 10 s,
  and `browser connect` and `navigate` say the reason (nothing listening, not a Chromium DevTools endpoint, no open
  page, ...) and what to do next.
- **`clawdcursor versions` no longer prints a Node `DEP0190` warning on Windows** (#407). It finds the global npm folder
  without running npm.
- **A Windows PowerShell cache folder no longer appears in the working directory** (#407). With a `USERPROFILE` that
  is not an absolute Windows path, PowerShell wrote `Microsoft/ModuleAnalysisCache` into whatever folder clawdcursor
  was started from; the process-start-time check now runs from its own private folder.
- **The host-ancestry log says why the process table could not be read** (#407): "timed out", "killed by SIGx", "exit
  code N" or the errno code, and it reads the table once more before giving up.
- **`clawdcursor resume` with no daemon says whose pause is on screen.** It printed "No running instance found" while
  a stdio server's pause was up; it now says nothing was answered and points at the card, where that pause is answered.
- **`clawdcursor versions` flags an old copy against the latest release, as `doctor` does.** The two disagreed about
  the same install ("older than v2.0.0" against "older than v2.1.0").
- **`clawdcursor status` says whether the daemon is running.**
- **`clawdcursor logs --errors` no longer calls a `task` run's own server a crash.** The runner ends that server on
  purpose; it is listed as having ended with its run.
- **`batch` counts its steps from 1.** A failure in the sixth step said "halted at step 5".

### Changed
- **The Windows pill no longer repaints itself every second** (#419, part of #414). Its labels now have the pill's own
  background instead of a transparent one, so the clock's tick no longer redraws the whole pill, as it did in 2.0.0.
- **The 2.1 site and README tell what clawdcursor does, show the benchmark and state the limits** (#401, #390). The
  README, clawdcursor.com and `docs/llms.txt` open with what it does for a person, then the benchmark (Windows, one
  agent, 15 tasks we built, with the one false "ok" it found), how the four steps (browser page, accessibility tree, OCR,
  screenshots) work, where it is weak (apps without accessibility info, canvases, games, CAD; only Windows measured),
  what protects you, and the error reports. They no longer say "no telemetry".
- **Unused files are no longer shipped** (#407, #418). The old PowerShell and shell scripts that `ps-bridge.ps1` and the
  macOS helper replaced, three 1.x smoke scripts, and the guides seed copy and marketplace spec are removed, along with
  unused internal methods. No tool, command or flag is affected.

## [2.0.0] - 2026-11-11

First published as 1.6.0 on 2026-11-10. It removes tools, CLI flags and the policy gate, which is a breaking change, so it is
renumbered 2.0.0 to follow semver; 1.6.0 is deprecated on npm. The code is the same apart from the "removed in 2.0" wording.

### Removed
- **Breaking: the built-in agent loop is gone.** clawdcursor no longer calls a
  model itself. It is a tool layer: your own agent (Claude Code, Claude Desktop,
  Codex, Cursor, a local Llama, …) drives the MCP tools.
  - Gone: the `task` compound tool (the compact surface is now `accessibility`,
    `system`, `window`, `browser`, `computer`, `batch`), the granular
    `submit_task`, `agent_status`, `abort_task`, `delegate_to_agent`,
    `task_logs_list`, `task_logs_current` and `get_system_prompt` tools, the
    `system` actions `delegate` and `system_prompt`, the scheduler
    (`scheduled_task_*`), the `clawdcursor task` command and the daemon's
    `POST /abort` route.
  - Use instead: call the compact tools step by step from your agent, or `batch`
    for a known sequence in one call; `system pause_for_user` to hand a step to
    the user; your agent host's own scheduler for recurring work; `clawdcursor
    stop` (or the on-screen pill) to stop. With `task {"action":"resume"}` gone,
    a pause on the compact surface ends only by the user (Resume on screen,
    `clawdcursor resume`, the dashboard) or its `done_when`; the granular
    `resume_task` stays.
  - `clawdcursor agent` is now only the HTTP MCP server: no model, no key, no
    provider check. `--no-llm` is still accepted and does nothing; the
    `--provider`, `--model`, `--text-model`, `--vision-model`, `--base-url` and
    `--api-key` flags are gone from `agent` and `start`. The HTTP MCP transport,
    `/stop`, `/resume`, `/health` and token auth are unchanged.
  - The removed flags and `clawdcursor task` now fail as an unknown option or
    command, followed by "removed in 2.0: clawdcursor no longer runs a model;
    your agent drives the tools". The same goes for the removed `doctor` flags.
- **Breaking: all model configuration is gone.** There is no provider, model,
  API key or base URL setting anywhere: the provider clients and key discovery
  (`src/llm/`) are gone, and so are the `AI_API_KEY` / `CLAWD_*_MODEL` /
  `CLAWD_PROVIDER` style variables and the matching keys in
  `.clawdcursor-config.json` (old files still load; those keys are ignored).
  `.env.example` is gone. `clawdcursor doctor` is now only a diagnostic (version,
  installed copies, consent, screen capture, macOS permissions, accessibility,
  skill registration): it no longer scans or tests providers, stores keys or
  writes a config, and its `--provider`, `--api-key`, `--no-save` and `--reset`
  flags are gone. `clawdcursor status` no longer reports an AI config. The config
  ladder (CLI > project file > user file > env > default) is unchanged for
  `port`, `debug` and `disableVision`. Configure the model in your agent host.
- **The dashboard's Tasks and Scheduled tabs**, task form, history and
  favorites, and with them the granular `favorites_list`, `favorites_add` and
  `favorites_remove` tools: they stored task strings for the built-in agent.
  Keep reusable prompts in your agent host. The dashboard is the pause banner, the log view, the connection
  status and the Kill button.

### Changed
- **A thin outline around the agent's window replaces the glow on every screen edge.** While an agent drives, the window it
  is working in gets a 3 px border (amber; blue while it waits for you), scaled per monitor. Nothing is drawn over the
  window's content or on the rest of the screen, and nothing at all when no window is known or that window is not in
  front: the pill alone shows an agent is in control. The border follows the window as it moves, resizes or changes, is
  click-through, never takes focus, and stays out of clawdcursor's screenshots and reads (on
  Linux and on Windows 10 before 2004, where a window cannot be kept out of a capture, it steps aside for each one).
  `CLAWD_NO_GLOW` is gone with the glow.
- **The pill and the outline close by themselves when clawdcursor is killed.** A host that hard-kills the process runs no
  exit hook; each drawer now exits when its stdin closes instead of staying on screen.
- **Keys are OS-aware from the first message.** The server reads the OS once at startup and its instructions say which
  OS this is and which modifier its shortcuts use ("This computer runs macOS: the shortcut modifier is cmd … not ctrl"),
  so an agent no longer guesses and sends Windows hotkeys to a Mac. `mod` is the one alias for the OS's modifier (cmd on
  macOS, ctrl on Windows and Linux); key examples in tool descriptions use it. An agent's explicit `ctrl+x` is still
  sent as Ctrl on macOS (terminals bind it): nothing is translated.
  - `shortcuts_list` / `shortcuts_run` offer and run only the shortcuts that exist on the current OS, with its keys. An
    entry with no chord there is not offered and no longer matches (before, `shortcuts_run` could match a macOS-only
    intent on Windows and press nothing). Fixed entries: system search, screenshots, the emoji picker and Task View are
    no longer handed to Linux with Windows chords; "force quit", "close all windows" and "switch windows of the same app"
    no longer fall back to `Alt+F4` / `Alt+Tab`; Safari, Notes and Messages entries are macOS-only; macOS "show desktop"
    is `F11` (Fn cannot be sent); Linux gets its own redo, minimize, and Thunderbird forward / mark-read chords (Outlook's
    `Ctrl+Q` quits Thunderbird).
  - clawdcursor's own key presses go through `mod`: `type_text`'s paste and the triple-click select-all no longer pick
    the chord with an inline OS check. The focus-time minimize of a phantom off-screen window (`Super+Down`) now runs on
    Windows only: on macOS it was `Cmd+Down`.
- **Agents are steered through the blind pipeline** (wording, order and result text; no tool or action added or removed).
  Read lines say to act by name and keep `@x,y` for elements with no name; `smart_click` is explained where agents look
  for it and its miss carries a next step; the sparse-tree hint, `SKILL.md` and `docs/llms.txt` use one SEE/ACT ladder in
  one call notation (`accessibility {"action":"smart_click","target":"<label>"}`); `computer` comes last, with its
  screenshot actions at the end of the enum; misses point at `smart_click` or `window list`; `[unverified]` appears only
  on calls whose effect nothing checked, and a read-back that confirmed it is `[confirmed]`; `expect` is usable from its
  description; every compound tool description is at most 1,024 characters.
- **The "little or no accessibility structure" hint needs a sparse tree**, not just a browser window: a browser needs 5
  named elements inside its page, any other window 5 named elements (a small dialog of named buttons is fine).

### Security
- **Breaking: the policy gate is removed.** clawdcursor no longer decides which actions an agent may take.
  - **What was removed.** The SafetyLayer (`src/core/safety.ts`, `src/tools/safety-gate.ts`) and everything it decided:
    the tool tiers that refused `open_file`, `close_window`, `clipboard_write`, browser `navigate` / `evaluate`,
    `open_uri` and `relaunch_with_cdp`; the label rules that refused by-name clicks on Send, Delete, Subscribe, Pay and
    the like; the URI-scheme and sensitive-app rules; the intent bypass; the confirm tier for shortcuts (`Alt+F4`,
    `Ctrl+W`, `Win+R`, `Cmd+Q`, …); `batch`'s `allowConfirm` and `dryRun` parameters, its `needs_confirm` step status
    and the `CLAWD_BATCH_ALLOW_CONFIRM` variable; the result codes `SAFETY_BLOCKED` and `NEEDS_CONFIRMATION`; the unused
    `safety` block of the config.
  - **Why.** It was not a security boundary. A click by coordinates never went through the label rules, so the gate
    stopped nothing an agent set on doing, while over MCP a "confirm" was a permanent refusal that blocked ordinary
    work (opening a Start-menu shortcut, closing a window the user asked to close) and pushed agents from acting by
    name onto screenshots. It also suggested a protection that was not there.
  - **What protects you now.** clawdcursor is a tool layer that runs with your own permissions. What to do is decided
    by your agent and by your MCP host's permission prompts, which read the tool annotations: reads carry
    `readOnlyHint`; the tools that are destructive by themselves carry `destructiveHint` (`close_window`,
    `open_file`, `open_uri`, `write_clipboard`, `cdp_evaluate`, `navigate_browser`, `relaunch_with_cdp`,
    `submit_report`, `batch`, and all six compact tools). No annotation changed from 1.5.27: `safetyTier` is now only
    0 (read) or 1 (input), and the former tier 2 / 3 tools keep their hint through a `destructive` flag. Agents are told to ask with `pause_for_user` before an
    irreversible action the user did not ask for. clawdcursor itself still always enforces: the user's **Stop**
    (`stopped.json`, every process, across restarts), the **pause**, the own-UI guard, **no stray input into an AI
    assistant's window**, token-authenticated loopback-only HTTP, `<untrusted-screen-content>` wrapping, one-time
    consent, and the never-type-credentials guidance. The injection fixes (GHSA-9ppf-38v8-h97v, GHSA-r54p-hj6c-2434)
    are code-execution fixes, not policy, and are unchanged.
  - **The hard key list** replaces the key blocklist: a handful of OS-level combos are never sent because they lock
    or end the user's session, or cut the agent off from the desktop. Windows `Win+L`, `Ctrl+Alt+Del`; macOS `Ctrl+Cmd+Q`,
    `Cmd+Shift+Q`, anything with Power / Eject; Linux `Super+L`, `Ctrl+Alt+Del`, `Ctrl+Alt+Backspace`,
    `Ctrl+Alt+F1`–`F12`, SysRq, Power. Only the running OS's list applies; every other shortcut is allowed. It is
    checked in one place, the input layer under every tool (`guardInputMethods`), on the normalized input, so a tool
    name, a batch, a named shortcut, a sequence (`esc win+l`), spacing, case, key order, an alias
    (`cmd`/`meta`/`super`/`win`) or a key held with `key_down` cannot get around it (the bypass classes of
    GHSA-35pc-g74h-p476 and GHSA-3v3f-5rwv-whc9). `Ctrl+Shift+Esc`, `Cmd+Opt+Esc` and (Linux) `Ctrl+Alt+L` are not on it. The `lock screen` entry of `shortcuts_list` / `shortcuts_run` is gone: it could only ever be refused.
  - `SECURITY.md` states the threat model, the guarantees, their limits and the scope.
- **Screen text cannot leave its block.** `read_clipboard` and `copy_all_text` built the `<untrusted-screen-content>`
  tags by hand around raw text, so a page containing the closing tag followed by fake clawdcursor output escaped the
  block; `copy_all_text` also put the window title outside it. Every tool result that carries page text, OCR, a tree,
  the clipboard, a field value, a window or tab title, an element name or a URL now goes through one helper
  (`untrusted-screen-content.ts`: a block for free text, quotes for a short name, defused JSON for JSON results), which
  makes the delimiter inert inside the text. Also fixed: `cdp_read_text`, `cdp_evaluate`, `cdp_list_tabs`,
  `cdp_switch_tab`, `smart_read`, `smart_click`, `find_element`'s DOM fallback, `window list`, `invoke` get-value,
  `wait_for`, `open_app` / `open_file` / `open_uri` / `navigate` window titles, verification reports, and batch step
  text cut in the middle of a block.
- **The hard key list counts held keys correctly.** `key_up` forgot a held key by family before releasing it
  (`key_down win`, `key_up rwin`, `key_press l` locked the screen): a key is now forgotten only when `key_up` names that
  same key and the release succeeded. Typed text was not checked at all (`key_down super`, then type `l`): with a key
  held, every typed character is checked with it. On Wayland an unknown key in a chord was typed as text with the
  modifiers held (`super+ll`): it is refused, as on X11. Held keys are tracked per server process.
- **`open_app` takes an application name only, and only starts an installed app.** The name is checked against an
  allowlist (letters, digits, spaces and `. _ + & ' ( ) # , ! @ -`): a path, a `scheme:` (`ms-settings:`, `search-ms:`,
  `file:`), a percent-encoded separator, a wildcard or an option-like string is refused and the agent is pointed to
  `open_file` or `open_uri`, the tools announced as destructive. On Windows the name used to reach
  `Start-Process -FilePath`, where a path to an `.exe` ran and a `scheme:` went to its protocol handler. A name outside
  the alias table is now resolved first, read-only, to a program (`.exe` / `.com`) on PATH / App Paths or to an app the
  Start menu lists under exactly that name (`Get-StartApps`; a packaged app, or a shortcut to a program — not a URL or
  document shortcut), and only that is started; nothing found means nothing started. Such a name is no longer typed into
  the Start menu or Spotlight, whose best match can be a document (`payload.exe`); macOS uses `open -a` only, which starts an app known to
  LaunchServices (that includes an app bundle sitting in Downloads).
- **More of the same review:** process and app names are quoted like titles (macOS `localizedName` and a Linux
  `WM_CLASS` are arbitrary strings); near-miss delimiters (`</untrusted-screen-content x>`, `…/>`, no closing bracket)
  are made inert too, in one linear pass that nested or overlapping tags cannot get through; `key_up` forgets a held key only for that one key by its own name (a chord such as `win+x` forgets
  nothing); an unknown key name is an error in every executor (Wayland typed `ll` as text, with Super held), and
  `key_down` / `key_up` throw on a chord or an unknown name instead of doing nothing.
- **Windows system programs are started by absolute path, from a private directory.** PowerShell (and `reg`, `tasklist`,
  `taskkill`, `netstat`, `rundll32`, `explorer`) were spawned by bare name, which Windows resolves in the current directory
  before PATH (CWE-427). They now run from `%SystemRoot%` by full path, through `execFile` with an argument array (the one
  shell `exec` of PowerShell is gone), and fail with a clear error if `SystemRoot` is unset or the file is missing.
  PowerShell children run in `~/.clawdcursor/run` (mode 0700), not the shell's working directory or the shared temp folder,
  which also keeps PowerShell's `ModuleAnalysisCache` out of a repository. Apps and terminals clawdcursor opens
  for the user start in the user's home (not in that private directory, and not wherever clawdcursor ran from); `windir` stands in
  when `SystemRoot` is unset, and the run directory is refused if it is a symlink and tightened to 0700.

### Fixed
- **`open_app` and `open_file` name a window only when it belongs to the app.** "Opened Calculator" could name another app's
  window whose title held "app" (the Store-app id ends in `!App`), and Calculator never started. A running window now counts
  only by identity: its process name, or its Store package (a framed Store window by the app it hosts). `open_file` on Windows
  passes drive paths with backslashes (a `/` read as a switch opened Documents) and never counts a File Explorer window.
  Paths with `'`, `$` or spaces open. macOS `open_file` / `open_url` / `open_uri` run `/usr/bin/open` (no shell, no
  Spotlight); Linux runs `xdg-open`. An app that is still starting says so: `Started "Designcenter" (ugraf.exe, pid=N) but its
  window isn't up yet … wait, then window focus`, within a bounded wait, instead of "no window appeared" after 39 s.
- **The outline follows the agent.** It moves on acts by name (`invoke`, `set_value`, `select`…), on the agent's `window
  focus` and on `open_app`, not only on mouse and keyboard input; reads don't move it. Its corners are rounded where the
  window's are (Windows 11, macOS).
- **`find` shows an element's value** (`[TextField] "Quantity" … value="30"`), as `read_tree` does.
- **`screenshot_region` and `zoom` with `space:"screen"` capture the area named on a Retina Mac.** They took the points as
  pixels: half the area, part of another window. One helper converts for both.
- **An action by name presses the element you can see (Windows).** `invoke` / `smart_click` took the first element in
  tree order whose name matched: in Designcenter NX, "New" was a link of a web view the window does not show (laid out
  at y = 31,000), and the answer was `Clicked "New" via UI Automation` while nothing opened. Now a match that is on a
  monitor and not offscreen wins, an element on no monitor is never pressed (`ELEMENT_HIDDEN`; `smart_click` then
  clicks the text OCR sees), and several visible elements with the name are listed with role and position instead of
  one being picked (`AMBIGUOUS`: pass `controlType`, or click the position). A label gives way to the control that
  shares its name, and of several visible matches only those inside the dialog that has the focus count (a toolbar
  and a dialog in one window both have "Close"). A minimized window is still driven by pattern, through the same
  choice with placement unknown (two controls of one name are ambiguous there too), and a miss never hands out a point
  on no monitor to click. Value reads and writes are unchanged.
- **`find` and the focused element mark an element on no monitor offscreen (Windows)**, as `read_tree` does: no
  position, listed after the elements on screen. `find "Model"` listed a hidden web view's text at y up to 31,000.
  The 20-result cut now comes after "on screen first", so hidden matches cannot crowd out the visible one.
- **`system ocr` with scope "window" answers in text rows and says first which window it read**:
  `@x,y "text"`, x,y the centre of the text in screen coordinates, after one line with the window's rectangle (210
  words were 15,000 characters of JSON, with the window named after the last element). It also says when the agent
  last worked outside that window, and when no window could be read and the answer is the whole screen.
- **A value read gives the field's value, and `set_value` says when it did nothing.** `get_value` on an empty text
  field answered with its label (macOS: `"Your name" = "Your name"`), so a set the app ignored read as "could not be
  read back: NOT verified". Now an empty field reads `""`, every bridge says whether the value itself was read
  (`readable`), and only a field that truly cannot be read (a password box, no value) is "NOT verified". A direct
  set that had no effect (the field is still empty, or unchanged) is typed once (its window in front, click, the focus
  confirmed on the field, select-all, keys) and the result names that path; one that is still empty fails with "the field still shows nothing". A clear that reads back empty
  on a readable field is confirmed. An element with no value is reported as having none, with its name given as its name.
- **A number box is a field.** Edge's `<input type="number">` is a UIA Spinner: `set_value` found "no editable field"
  and `get_value` answered its name. Windows now reads and sets it through ValuePattern or RangeValuePattern, macOS
  treats a stepper (AXIncrementor) as a value target, and the keyboard fallback types into a Spinner / spin button.
- **The pill names the app by its own name.** On Windows it is the exe's file description ("Clicking in Designcenter
  NX", not "Clicking in Ugraf"), read once per process; macOS already gave the localized name; elsewhere the process
  name as before.
- **The session log says which app a call acted in, by input or by name** (`app`: the app's name only, never a window title).
  It is left out for browser acts and for by-name acts on a window that is not in front, where it isn't known.
- **`computer key` takes `repeat`** (1 to 100): the key or sequence is pressed that many times. It was dropped without
  a word and the key pressed once.
- **`set_value` and a replacing `smart_type` succeed only when the field holds the value.** Every path (native set,
  keyboard fallback, element ref) ends in one read-back of the whole field. The same text (whitespace and case aside) is
  `[confirmed]`; a number is compared as a number, so `30.0`, `30,00`, `30 mm` and `$30.00` hold `30` while `300` and
  `10030` do not. Text with more after it (an inline suggestion) or in another format (`1,000` for `1000`, a phone or
  card number in groups) succeeds but says NOT verified and quotes the field, as does a field that cannot be read (an
  empty read never confirms a clear). Anything else (a field that ignored select-all and
  kept its old text) is `READBACK_MISMATCH` with what the field shows, not a success or a "read back ✓". A `get_value`
  miss carries its reason (`NOT_FOUND`, `UNSUPPORTED_ACTION`, `TIMEOUT`) instead of `UNKNOWN`.
- **Input never lands in an AI assistant's window by accident.** `type`, `key`, click, drag, scroll and by-name acts
  (`invoke`, `set_value`, `toggle`, `select`) are refused when the window in front is Claude, ChatGPT, Codex, Cursor,
  VS Code (and Insiders), Windsurf or Zed, or an app this server was started from (stdio), unless the agent focused or
  opened it on purpose. A launch that surfaced no window excuses only a window of the app it started. A foreground the
  adapter only guessed at (Linux without xdotool) never blocks.
- **`find` and `invoke` stay in the window the agent works in.** With several windows of one process (Edge, Explorer,
  Office), Windows searched every window for `find` (so names from the user's other windows of that app reached the
  agent) and took the first window for `invoke`. Both now search one window: the foreground window when it belongs to the
  process, else the process's topmost window. macOS searches the key window (and the main window when a panel is key),
  Linux the active window and its open popups. A miss says only the front window was searched and how to work in another.
- **`invoke` expands and collapses** an expandable element (a `<details>` summary, a disclosure button) and says which
  way it went; a miss reports the click's reason, not "TogglePattern not supported" from the last fallback.
- **A found-but-unsupported miss is `UNSUPPORTED_ACTION`**, not `NOT_FOUND`.
- **Window titles match through invisible characters** (the zero-width space in Edge's title) in focus, `expect` and
  scoping, on every OS.
- **`system copy_all_text` accepts `scope`**, which the `system` schema lists for `ocr`.
- **A waiting `pause_for_user` says how it ends.** If the user tells the agent in chat that they are done, the reply now
  says to ask them to click Resume on the pill.
- **The dashboard shows a pause for the user again.** The Resume / End banner was
  fed by the removed `agent_status` tool. It now reads the pending pause
  (message, choices) from `GET /resume`, which needs the token like
  `POST /resume`; the public `/health` is unchanged and carries no pause.
- **macOS: opening a web `<details>` section and choosing from a web dropdown work.** `expand` used to say "Expanded"
  when it had only opened the page's context menu (AXShowMenu), `collapse` failed, and `select` on a `<select>` found
  no options and left that menu open. Expand and collapse now report only what they read back
  (`data.expandState`). A web `<summary>` (no AXPress, read-only AXExpanded) is opened with focus + Return. The
  accessibility helper never presses that key itself: it asks for it, and the macOS adapter sends it through the same
  input guard as every other key (stop, clawdcursor's own control, the window the agent works in), to the app in front
  only; if that is not the element's app the miss says to `window focus` first. A pop-up button opens with AXPress and
  closes with AXCancel (Escape only if its list is still up, through the same guard); a button with `aria-haspopup="listbox"`, whose list WebKit draws as a plain AXList and whose open state it does not report, is confirmed open by the list that appeared next to it and closed with Escape. A list counts as the control's own
  only if it hangs under the control or sits next to it, and an expand counts only a list that appeared with the press,
  so a page's always-visible menu, a context menu or another pop-up's list is never taken for it. `state` of a
  disclosure triangle reports `expandable` / `expanded`; an open pop-up's options appear in `find` / `read_tree`;
  `select` re-reads a control that still shows the old value for up to 1.5 s before calling a late-updating pick a
  failure, and closes whatever an unconfirmed press may have opened; a failed expand or collapse says why. Only a
  disclosure triangle is pressed to expand it. **Behaviour change:** a native button that only opens a menu through
  AXShowMenu now misses on `expand` (it used to report "Expanded"); use `invoke` for it.

## [1.5.27] - 2026-11-09

### Fixed
- **Typing goes only where the agent was working.** Windows `set_value`'s keyboard
  fallback types only when the target's own window is in front, and an owned
  dialog in front (Save As) counts as that window (#314, #331). A typed value
  that cannot be read back is reported as not verified instead of set.
- **A stop always stops, and says so first.** A stop also refuses hover,
  clipboard writes, page script and tab switches (#319). A stopped call now
  answers "stopped by the user" before any other refusal (#329).
- **Ticks, dropdowns and expanders read and change the same way on Windows,
  macOS and Linux** (#323). `toggle` reports the state it actually reached, or
  says the change was not confirmed (it reported the state from before the
  toggle on Chromium) (#329). `select` by name aims at the dropdown, not its
  label (#329). Actions by name (`focus`, `toggle`, `set_value`, `select`) prefer the control over a label with the same name, a toggle or select that read its result back is reported as confirmed, and a failure says why (#332). `expand`, `collapse` and `toggle` no longer fall back to
  clicking whatever had the name.
- **Linux reads deep web pages** (#315): the tree walk reaches 40 levels, and a
  cut tree is marked partial. Searches have their own budget (5,000 elements,
  7 s) and say when and why they were cut, instead of "not found" (#331). Names
  starting with `-` work.
- **Failures say why** (#317): a Windows bridge command that fails returns its
  reason, and the click fallback runs.
- **The compact `accessibility` tool no longer lists actions it cannot run** (#320).
- **"confirm" alone no longer gates a click** (#321), and the refusal names the
  real way forward (ask the user with `pause_for_user`).
- **A bad API key stops only the built-in agent, not the server** (#322).
- The daemon no longer prints "CDP connected" after a failed connection (#329).

### Added
- **Logs that explain what happened** (`~/.clawdcursor/logs/`), to fix bugs from
  (#324, #330, #331):
  - `tool.done` for every call: tool, action, time, outcome and result code.
  - `step.slow` for any internal step of 1 s or more (a PowerShell start, a
    bridge command), and per-call step totals for slow calls.
  - `mcp.start`, and `mcp.exit` with the reason and the call it cut off. A
    server that was killed or crashed is reported at the next start.
  - `control.stop` / `control.resume` with who did it, `pause.end` with the
    outcome, and `crash`.
  - No typed text, clipboard, error text, element names or window titles: a
    failure is logged by its result code. Crash stacks keep only the frames,
    with your home folder removed.

### Deprecated
- **The built-in agent loop is deprecated and will be removed in 1.6.** The
  `task` tool, `submit_task`, `system delegate`, the `clawdcursor agent` model
  loop, the doctor's model/provider setup and the scheduler go away, and
  clawdcursor will no longer call a model itself. Drive the MCP tools from your
  own agent instead (Claude Code, Codex, Cursor, …); the daemon's HTTP MCP
  transport stays for remote use.

## [1.5.26] - 2026-11-05

### Security
- **Windows: text could run as PowerShell code (GHSA-9ppf-38v8-h97v, high).**
  Clipboard writes (`type_text`, `smart_type`, `copy_all_text` and the restore
  of the user's clipboard), app launches, window-title lookups and
  `relaunch_with_cdp` quoted values into PowerShell source, and the quoting
  could be broken by other characters PowerShell treats as quotes, so text
  from a document, a page or the clipboard could break out and run commands
  with no confirmation. Values now reach PowerShell only as data: clipboard
  text on stdin, names and titles as environment variables, and a window pid
  only when it is an integer. Large clipboard writes, which failed on the
  command-line length limit, work too. macOS and Linux were not affected.
  Versions through 1.5.25 are affected. Reported by @Sauron-sol (CleanIssue).

### Fixed
- **macOS: `window focus` names secure input as the cause (#267).** While a
  password field holds secure input, macOS sends keys and focus only to that
  app, and a focus ended with a vague "focus went to Google Chrome" / `UNKNOWN`.
  The focus read-back stays the assertion (a successful accessibility call is no
  evidence); when it fails, clawdcursor now checks `IsSecureEventInputEnabled()`
  and, if on, finds the holder (`kCGSSessionSecureInputPID` via `ioreg`) and
  returns a typed `SECURE_INPUT` result: "secure input is on (held by <App>, pid N)
  ... Close or leave the password field in <App>, then try again", with a
  `pause_for_user` next step. If the check cannot answer, the old message is
  kept. macOS only; no `open -b` fallback.
- **A field below the fold is scrolled into view, not refused.** On a long web form,
  `accessibility find_field` returned a field, then `set_value` / `invoke` on its
  `{element_id, snapshot_id}` failed with "element is off the active window", and
  `smart_type` with the field's label said "Could not find element". The ref check
  took "outside the window's rectangle" to mean "in another window", but a page
  element below the fold reports bounds past the window's edge. The element is
  now scrolled into view with the platform's own call (Windows: UIA
  `ScrollItemPattern.ScrollIntoView`, else `SetFocus`; macOS: `AXScrollToVisible`;
  Linux: AT-SPI `Component.scroll_to`), its bounds are read again, and the act
  lands where it is now. It is still refused when it belongs to another window of
  the app, when the platform cannot scroll, or when the scroll leaves it out of
  view, and the error says which ("could not be scrolled into view (...)",
  "scrolled but still not visible"). Scrolling sends no input and does not change
  the window the agent is bound to (the active window is read again afterwards and
  the act is refused if its handle, title or bounds differ); a stopped session does
  not scroll. The platform looks only in the active window and picks the element
  nearest the last-seen bounds, refusing when several share the name; the result is
  then checked to be the referenced element (name, role kind, size). A scroll moves
  every other element in the snapshot, so the snapshot is invalidated and the next
  ref must be compiled afresh. Window titles and element names in these errors are
  wrapped as untrusted screen content.
  `smart_type` with a target now also looks the field up in the compiled UI the
  way `find_field` does (a field's label need not be its accessibility name) and
  scrolls it in. Verified live on Windows 11 / Edge; the macOS and Linux calls are
  unit-tested but still need a run on a real Mac and a real Linux desktop.

### Added
- **The pause prompt is now a card: choices and a text box.** Agents asked their
  questions in their own chat while the user was looking at the screen (a yes/no on a
  YC application had to be typed). `pause_for_user` takes `choices` (2-6 short options,
  at most 40 characters each, de-duplicated: one button each) and/or `input`
  (`{placeholder?, multiline?}`: a text box with "Don't type passwords here"), and
  returns `{status:"replied", choice:"<exact option text>"}` or `{status:"replied",
  reply}`. Bad values are rejected with the limit named; `done_when` cannot be combined
  with a question. Resume / End task are unchanged, and a pause without `choices` /
  `input` looks and behaves as before. The overlays print `BANNER_CHOICE <index>`
  (the text is looked up by the daemon, never taken from the overlay); the card reaches
  them as JSON in `CLAWD_BANNER_CHOICES` / `CLAWD_BANNER_INPUT`. Windows and macOS show
  the text box on the card; on Linux the pill cannot take the keyboard, so the
  button reads "Type an answer" and opens the box. Only the user on screen can choose
  (an agent's `resume_task` stays unverified), and a choice is never a safety approval:
  Send / Delete / Pay confirmations are decided by the safety layer alone.
- The MCP instructions, the `pause_for_user` description, the skill and `llms.txt` say
  it plainly: while an agent is driving the desktop the user is watching the screen,
  not its chat, so it should ask on the pause card (with `choices` when there are
  options) rather than in its own chat.

### Changed
- **A redesigned pill that says what the agent is doing.** The running pill read
  "desktop control in progress - double-click to stop" behind a red dot that looked
  like an error, and a wait looked the same as finished work. It now shows an amber
  dot, the current action and app ("Typing in Edge", "Opening a page"), the time since
  it appeared, and a Stop button (a double-click anywhere still stops). Each guarded
  input names its method once it passed the foreground and stop checks, and the
  daemon sends the label as one `ACTIVITY <text>` line on the pill's stdin when it
  changes; a refused input names nothing. The app is named only for keys, typing and
  the pointer, which read the window in front first. The pause card has the same
  look with a blue outline, "waiting for you" and the app, and one full-width row per
  choice. Answers, focus handling and the stdout lines are unchanged on all three
  overlays.

## [1.5.25] - 2026-11-02

### Changed
- **A step the agent may not take is handed over, not the whole task.** Agents
  turned down whole tasks (an APNs key, an App Store review account, notarization)
  because one step was something their own rules forbid: creating an account,
  downloading a private key, entering a secret. The MCP instructions, the
  `pause_for_user` description and the skill now say that such a step is a
  roadblock like a sign-in: hand over that step, as wide as the agent's rules draw
  it, and do the rest they allow. When a secret must go into a field or a terminal
  prompt, the agent puts the cursor there and asks only for the paste ("Paste your
  app-specific password, press Enter, then click Resume"),
  then passes the saved key's file path or keychain profile name, never the secret.
- **The daemon binds `127.0.0.1` only, and `--allow-remote` is gone (#293).**
  `server.host` in the config was never read, so the daemon always bound
  loopback and `--allow-remote` never did anything. Rather than open the
  desktop-control port to the network, the flag and the `server.host` setting
  are removed. To drive clawdcursor from another machine, tunnel the port:
  `ssh -L 3847:127.0.0.1:3847 user@host`.

### Security
- **Dependency advisory cleared.** `follow-redirects` (pulled in through
  jimp) is updated to 1.16.2 for GHSA-mrwp-f3q8-3g9p (high). Lockfile only.

### Fixed

- **A stop really stops, and keys go only to the agent's window (#294).** An
  agent queued a batch: wait 30 s, then Ctrl+L and paste a URL with Enter.
  During the wait the user stopped clawdcursor and switched to the Claude app.
  The keys and the URL landed in the Claude app, and every step said ok. There
  were three causes:
  - "Stop" was not a state. The pill's double-click ended the stdio server, and
    the host started a fresh one on the agent's next call, which knew nothing of
    the stop. `clawdcursor stop` could not reach stdio servers at all.
  - Nothing checked which window was in front before a key, a paste or a click.
  - The pill hides 30 s after the last action, and a wait is not an action, so
    during the wait there was no pill to double-click.

  Now a stop (the pill, `clawdcursor stop`, or the dashboard's Stop) is shared by
  every clawdcursor process and survives a restart:
  - every call answers "stopped by the user", a running `wait` ends at once, the
    rest of a batch does not run, and a call already running is refused at its
    next key, click, element action, window change or page action;
  - only the user gives control back: their Resume on the agent's next
    `pause_for_user` prompt, `clawdcursor resume`, or starting the daemon. The
    daemon no longer exits on a double-click.

  Every key, paste, click, drag and scroll first checks that the window in front
  is still the one the agent was working in. If it is not, nothing is sent and
  the agent is told "foreground changed: you were working in msedge, but claude
  is in front now". A new window within 5 s of the agent's own click, Return or
  shortcut is the agent's own doing; a change after a longer gap is the user's.
  `window focus` binds the agent to a window on purpose.

  A batch that acts at any step shows the pill from its start, and the pill
  stays up while a call is still running.
- **macOS: a capture without Screen Recording is refused on every install,
  and `doctor` asks the same question (#276).** 1.5.24 said every capture is
  checked first, but it checked only when the screenshot helper was built.
  An npm install without the Xcode Command Line Tools has no helper, so the
  check was skipped and screenshots and OCR still returned the wallpaper and
  menu bar. With no helper, macOS's own permission check
  (`CGPreflightScreenCaptureAccess`) is now asked through `osascript`, which
  needs no Command Line Tools and captures nothing (no prompt, no flash). The
  function is bound by hand: CoreGraphics' scripting bridge does not declare
  it, and on macOS 26.5 the plain call failed, so the check never answered. A
  denial is `CAPTURE_DENIED`. A grant is remembered for the process, so
  captures no longer each start a check. A denial, a check that could not
  answer, and a helper that would not run are never remembered, and a failed
  helper capture forgets the grant. When the check cannot answer, the capture
  still goes ahead, and the `computer screenshot` and `zoom` replies now say
  that Screen Recording could not be checked: the stderr warning never
  reached an MCP agent. `doctor` and status asked
  ClawdCursor.app's own entry, which captures never use: on a real Mac they
  printed "DENIED ... enable ClawdCursor" while captures worked. They now
  run the capture check, say "could not check" when it cannot answer, and
  name the app to enable: the app running clawdcursor. `doctor` notes that
  its answer is for its own terminal, and that the MCP server captures as its
  host app (e.g. Claude), which needs its own grant. The denial says that a server started
  without an app (launchd, ssh) needs node and screenshot-helper enabled
  instead. The build hint no longer says `cd native && ./build.sh`, which
  fails from an npm install: it names `xcode-select --install` and the
  package's own build script by its full path.
- **`server.port` in the config is used (#293).** The daemon only read a flat
  `"port"`, and `--port` always defaulted to 3847, which outranked the config
  file. `{"server":{"port":N}}` and `{"port":N}` now both work, `--port` still
  wins when given, and the "port already in use" check looks at the port the
  daemon will really bind. The files are read in layer order, so a flat `port`
  in the project's `.clawdcursor-config.json` outranks a nested `server.port`
  in `~/.clawdcursor/config.json`. `stop`, `resume` and `task` find the daemon
  on the port it recorded in its own lock file (`~/.clawdcursor/start.pid`,
  used only while that process is alive), else 3847. Like the token file, the
  lock is mode 0600 on macOS and Linux; on Windows it inherits your user
  profile's permissions. They never
  read the port from a config file, so a repo you run them in cannot redirect
  the bearer token to another port. A `--port` that is not a whole number from
  1 to 65535 is refused with "Invalid port number" on every command.
- **`--no-vision` keeps screenshots from every model.** The flag (and
  `CLAWD_DISABLE_VISION=1` / `"disableVision": true`) was read and then
  ignored, so screenshots still went to the model. Now the built-in agent is
  not offered a screenshot tool, even inside a batch, its instructions no
  longer mention screenshots, and it never sends an image. The MCP surface
  (HTTP daemon, and stdio for the env var or config key) refuses any call or
  batch step that would return an image. Accessibility and OCR still work. The unused
  `CLAWD_DISABLE_VERIFIER` / `disableVerifier` setting is removed; the
  verifier it switched off no longer exists.
- **The destructive-label rule checks every element `invoke_element` may act
  on.** The gate took the first non-empty of target/name/text/label/title/
  selector. It never looked at `automationId`, and it only looked at an
  `element_id` ref when no name was given. `invoke_element` acts on the ref
  first, then `name`, then `automationId`. So `{automationId:"Send"}`, or
  `{name:"Reply", element_id:<the Send button>}`, pressed Send with no
  confirmation. The MCP gate, the agent loop and its `batch` now check every
  selector present, each on its own, and the strictest decision wins: any one
  that matches (Send, Delete, Pay…) asks for confirmation, unless the user's
  task asked for that same action.
- **A key combo that isn't a string can't skip the keyboard gate.** The
  safety gate classified `combo`/`key` only when it was a string, while the key
  tool pressed `String(value)`. A `batch` step, which gets no per-step schema
  check, with `key: ["alt+f4"]` therefore skipped the confirm tier and pressed
  Alt+F4. The gate now reads a non-string value the way the handlers do, and
  the key tool refuses one outright.
- **The key blocklist matches a combo however its modifiers are spelled.** It
  compared spellings, while the executors accept aliases: `control`,
  `option`/`opt`, `escape`, and `super`/`meta`/`windows`/`cmd`/`command` for
  the OS's super key. So `super+l`, `control+shift+escape` and `option+f4`
  matched nothing, passed the safety gate and the hard-block backstop, and were
  pressed as Win+L, Ctrl+Shift+Esc and Alt+F4. The blocklist now reads each
  `+`-separated token whole, as the executors do. It resolves every spelling an
  executor accepts, including the nut-js key names, left/right variants
  (`LeftWin`, `rightctrl`, `super_l`) and `forwarddelete`, and puts modifiers in
  one order before matching. It classifies a super-family
  token as what this OS presses for it: Command on macOS, the Super key on
  Linux (so `cmd+l` is blocked there: it locks the screen), and on Windows the
  Windows key for `super`/`win` but Ctrl for `cmd`/`command`/`meta`. The two
  Windows executors used to disagree on that (one pressed `cmd+l` as Ctrl+L,
  the other as Win+L); both now press Ctrl, so a Mac-trained model's `cmd+l` is
  the address bar on Windows, not the lock screen.
- **`shortcuts_execute` gates the chord it resolves.** The safety gate saw only
  `{intent, context}`, and the chord the intent resolved to was then pressed
  with no blocklist or destructive-label check. So `close window` pressed Alt+F4
  and `send email` pressed the send shortcut with no confirmation. The resolved
  chord now goes through the same gate as `key_press`, with the shortcut's intent
  as the label. A blocked chord is refused. A confirm-tier chord, or an intent
  like send/delete, returns `safety confirm` and says to press the chord with
  `key_press` once the user approves.
- **A compound action is gated like the granular tool it runs.** The gate took
  a compound action's tier from its own name table. That table had `open_file`
  and `navigate_browser` at input tier, while both tools declare tier 2. So
  `window`/`system {action:"open_file"}` and `window`/`browser
  {action:"navigate"}` ran without the confirmation the granular tools ask for.
  The gate now never goes below the declared tier of the tool a compound action
  dispatches to. The projected `minimize_window_to_taskbar` declared tier 2,
  against the tier 1 its own source and the `window` compound give it. It is
  now tier 1, so minimize stays unconfirmed on both surfaces.

- **macOS: `window list` says which apps have windows on another desktop
  Space (#278).** The accessibility API only sees the windows of the Space on
  screen. With one hop to a full-screen Space, the list read "Windows (2)"
  while a whole desktop of windows sat on Desktop 1, and nothing said the
  list was incomplete. The helper now finds those windows with CGWindowList
  plus the WindowServer's Spaces lookup. The list ends with a line naming the
  apps whose windows are on another Space, and it notes that `window focus`
  on one of them switches the screen to that Space. On a macOS where the
  Spaces lookup isn't available, nothing is claimed either way.

## [1.5.24] - 2026-10-26

### Fixed

- **A refused call is logged and reported as refused.** The safety gate logs
  `safety.decision allow` before the screenshot-binding and pause/own-UI
  guards run. When one of those then refused the call, nothing else was
  logged, so stderr showed only "allow" for a call that never ran. Those
  guards now log `safety.refused` with the guard and the reason, on the
  direct route and for each `batch` step. The session report (`system
  report`, `clawdcursor report`) counts refusals separately from errors and
  lists their reasons on their own, so a session where the pause guard did
  its job no longer reads "errors: 3". This covers a batch a guard halted and
  a call stopped by the consent prompt.
- **OCR `confidence` is the engine's own value or absent (#275).** It was
  presented as a comparable per-word score, but:
  - Windows.Media.Ocr has no confidence, so every Windows word claimed 1.0;
  - macOS Vision returns a per-line level (0.3 / 0.5 / 1 in the shipped
    configuration, measured on a Mac), not a fine-grained score;
  - a missing value was read as 0, which made the word look unreadable.

  The Windows scripts no longer invent a value, and a missing score stays
  absent. The `ui-map` and `smart_click` paths treat no score as neutral, so
  Windows behaves as before. The `ocr` tool description says what the value
  means: low means the engine likely misread the text, and 1 does not mean
  the text is right.
- **`clawdcursor doctor` and the status check work on a Mac without the native
  helpers.** When the helpers had not been built (no Xcode Command Line
  Tools), the permission check stopped at "ClawdCursor app binary not found"
  instead of falling back to its own probes, so `doctor` and status failed.
  It now falls back as intended. Asking for the permissions without the
  binary says how to build it.
- **Each compact action's required fields are published (#273).** The
  compound schemas merge every action's fields and mark them all optional, so
  nothing said which action needs which: `accessibility find_button` with
  `target` (a real field of `smart_click`) passed the MCP layer and then failed
  on the missing `intent`. The `action` description of every compound now
  lists each action's required fields under the names it accepts, generated
  from the delegates (e.g. `find_button: intent; find_field: purpose`).
- **macOS: an open popover is no longer invisible** (#273). With Freeform's
  "Insert Shape" popover open, `read_tree`, `compile_ui`, `find_button`,
  `find` and `invoke` saw the button that opened it and nothing inside it.
  AppKit puts an open popover under the control that presented it, and the
  walk never reads a button's children (they are decoration). It now reads
  them only for an open popover, in the helper and the JXA fallbacks. In the
  helper, a control with no title, description or text label is now named by
  its help text (tooltip), so icon-only buttons can be found by name.
- **The browser comes to the front when the agent opens a page (#277).**
  `browser` actions work over CDP whatever the window order, so the browser
  the agent drove could stay hidden behind other apps for a whole session,
  and the person watching never saw it. New policy, on every OS: a
  successful `navigate` selects the agent's tab and raises that browser's
  window. The window is found by the process id of the browser the agent is
  connected to, so a second Chrome running alongside is never raised by
  mistake. Connecting alone stays quiet. If the
  raise fails, it is logged and the navigation still succeeds.
- **A failed capture or OCR read says so instead of passing for a real result.**
  On macOS without Screen Recording, screenshots and OCR used to return an
  image of only the wallpaper and menu bar, which looked like a real but
  stale screen (#276). Every capture is now checked first and refused with
  "Screen Recording permission denied" (`CAPTURE_DENIED`). An OCR read that
  fails now reports its error. It used to come back as "No text detected",
  which hid the cause on macOS window reads (#274). A window that is partly
  off screen is read only where it is on screen, instead of shifting the
  region onto other pixels.
- **`expect` is checked on every action.** Only some tools checked it; on the
  others (`window`, `system`, `browser`) the parameter wasn't even published,
  so it was stripped before arriving (live macOS: `window focus` with a failing
  `expect` said nothing). Every action except `batch` and `task` now publishes
  it. Actions that don't check it themselves get the same check after they
  run; a malformed `expect` is refused before anything runs.
- **The pill is the user's: the agent never reads, presses or types into it.**
  On a live Mac, `accessibility read_tree` with the pill's process id returned
  its tree, and the pause prompt's Resume button could be found and invoked by
  name, which would have faked the user's answer. Now any call aimed at an
  overlay process (by pid, or by its process name) is refused (`OWN_UI`). While
  a pause waits for the user, every call is refused (`PAUSED`), reads included,
  except the ones that wait on, end or report the pause. This holds across
  processes: a pause shown by the daemon also stops a separate MCP server, and
  a new pause waits behind it rather than stacking a second prompt. The
  overlay never shows up in window lists, so a lookup by a shared name such as
  `powershell` cannot land on it. A `done_when` check that the prompt itself
  would satisfy (its text, or a button such as Resume) is rejected. On macOS,
  the pause prompt's reply box is no longer counted as an app that may be
  typed into.
- **A failed `window focus` says why, on every OS.** On macOS, focusing by name
  or title while the screen was locked said "No matching window found." (the
  lock error was swallowed). It now refuses with the locked-screen message.
  Windows and Linux reported no reason at all: they now name the missing
  window, a missing `wmctrl`, or a window Windows would not bring to the front.
  Windows no longer sends a focus with nothing to aim at when no window
  matches the name.
- **A failed action keeps its own error.** With an `expect`, a failure like
  "window not found" used to wait 2 s and then be reported as a DEVIATION
  ("it ran but the effect was not seen"), when nothing had run.
- **`computer drag_path` takes the array it is documented with.** The schema said
  array, the code only accepted a JSON string, so every well-formed call failed
  and nothing could be drawn. A new test fails if two actions of one tool ever
  declare the same parameter with different types.
- **A failed window-title check names only the window in front,** not every
  open app's title (other titles can hold private text).

- Security: zod 4.6.7 (GHSA-mrhx-c7xc-m3w5, high) and body-parser 2.4.0
  (GHSA-27r3-jxmh-p828, high; under express).

- **The pill and glow are no longer in screenshots or OCR.** They're for the
  person at the screen, but were real windows in every capture and sat over
  apps' toolbars. Now:
  - **Windows:** excluded from capture (`SetWindowDisplayAffinity`).
  - **macOS:** `sharingType = .none`, and the screenshot helper filters the
    `clawd-overlay` app out.
  - **Linux:** the pill steps aside for the capture (the glow stays; X11 and
    Wayland cannot exclude a window).
  Excluded windows still show on your own screen and take clicks. They are
  also left out of your own screenshots and of screen sharing (Teams, Zoom).
- **`find` that matches nothing says why.** In a window with real structure it
  now says "no element named X among N named elements" and lists the closest
  names (as untrusted screen content). It used to claim the app had "little or
  no accessibility structure" (live macOS: Freeform has 34 named elements).
  That advice is now given only for genuinely thin windows.

- Found in a live macOS test run:
  - **A password field's text is never echoed.** Typing into one now
    reports `into a password field (not echoed)`; the reply used to repeat
    the secret.
  - **No more queued, stale pause prompts.** A `pause_for_user` with a
    different message while another is on screen returns `busy` right
    away, instead of queuing a prompt that would surface later.
  - **`expect` passed to a tool that does not check it is reported as
    ignored,** instead of being dropped silently.
  - **`copy_all_text` returns a document's text exactly** when there is
    nothing to clean: blank and space-only lines are kept.
  - Typed character counts count an emoji as one.

### Added

- **Typing leaves your clipboard alone, and reads the field back.** Plain
  text up to 120 characters is typed as keystrokes; the clipboard is never
  read or written. Longer text, or text with a newline, tab or non-ASCII
  character, is still pasted as literal text (verified, clipboard restored).
  After typing, the focused field is read back. If it shows the text, the
  result says `(keys, read back ✓)` and counts as `[confirmed]`. Before a
  submit (text ending in a newline), Return is pressed only when the field
  ends with the typed text; otherwise it is not pressed (`READBACK_MISMATCH`)
  and the result shows what the field holds, as untrusted text, so the caller
  can decide. Password fields and fields that expose no text are not judged.
  On Linux/Wayland, where the typing helpers would show the text in the
  process list, text is pasted, and a failed paste stops rather than types.
- **Screenshot-bound clicks.** Each screenshot now has an id (`s3`), and
  remembers which windows existed. An image-space click, drag or scroll is
  refused before anything moves when it names an older screenshot, when there
  is no screenshot at all, or when a window the screenshot did not show is in
  front (a dialog or another app opened). Clicking into a window that was on
  it is fine. Limits: where the platform gives no window handles (macOS),
  windows are told apart by process; a second taskbar click from one
  screenshot can be refused (the taskbar is not a listed window). The refusal says so
  (`STALE_SCREENSHOT`) and suggests a fresh screenshot. This applies inside a
  `batch` too. Accessibility coordinates (`space:"screen"`) and actions by
  name are unaffected. `computer` takes an optional `shot` to name the
  screenshot.

- **Every action result and every error says what happened, in one line.**
  `[confirmed]` (an `expect` check saw the effect), `[unverified]` (it ran,
  nothing checked it), `[refused · CODE …]` (it did not run: safety gate,
  consent, locked screen, a system dialog has the keyboard) or
  `[failed · CODE · hint · next]`. The codes are stable (`NOT_FOUND`,
  `TIMEOUT`, `STALE_REF`, `DEVIATION`, `INVALID_ARGS`,
  `NEEDS_CONFIRMATION`, …), and `next` is a safe call in the caller's own
  tool names. MCP results get it on every action (not on reads, or on
  calls that return a value such as `build_uri`); the built-in agent on
  errors only, so successful steps cost its model nothing. JSON results and
  batch reports are unchanged.

## [1.5.23] - 2026-10-21

### Fixed

- **Windows: `find`, `wait_for` and `invoke` no longer match single
  letters.** An element whose name sits inside the request matched however
  short it was: a lone "C" from a PDF tab matched "User code 0" and "MCP
  Registry". That reverse match now needs a real part of the request (3+
  characters, at least half its length), close to macOS and Linux, which only
  match the forward way.

## [1.5.22] - 2026-10-20

### Added

- **A pause ends the moment the user's step is done.** `pause_for_user`
  (MCP) and the built-in agent's `ask_user` take `done_when`: what is true
  on screen once the user has done their part (the same checks as
  `expect`). clawdcursor checks it every 1.5 s and continues by itself, so
  the prompt goes from blue back to amber with no Resume click. A
  `done_when` that is already true is rejected. Resume still works.

### Changed

- **Agents ask the user for one step only.** Tool descriptions, the MCP
  instructions and SKILL.md now say: hand over only what the user must do
  (a sign-in, a 2FA code) and do everything before and after it yourself.

## [1.5.21] - 2026-10-20

### Fixed

- **`set_value` with no field name or role types nothing.** It fell back to typing
  into the window's largest editable field (seen live: the browser's
  address bar) and reported `Set "" = … chars`. It now fails and says to
  name the field, pass a `compile_ui` reference, or use `type`.
- **macOS: a failed screen capture at startup no longer breaks every tool
  (#244).** With no screenshot helper and no Screen Recording grant, the
  startup probe failed and took `window`, `key` and `accessibility` down
  with it. The screen size now comes from NSScreen; only screenshots and OCR
  fail, and they say how to fix it.
- **Windows: `copy_all_text` no longer returns lines of placeholder
  characters.** UIA TextPattern marks each embedded object (an image, a
  link, a frame) with U+FFFC; they are dropped, as on Linux.
- Preferences seeding for the agent's own browser profile no longer checks
  for the file before reading it (CodeQL `js/file-system-race`).

### Changed

- Dependencies: vitest 5, playwright 1.64, ws 8.22, supertest 7.3.
- Security: follow-redirects 1.16.1 (GHSA-q3jh-wrc6-jgq8, high), deep under
  nut-js, reachable only through jimp's font loader, which clawdcursor does
  not use.

## [1.5.20] - 2026-10-20

### Fixed

- **The "desktop control in progress" pill no longer blocks the agent's own
  clicks.** It sits at the top centre — where browsers keep their tab strip
  and address bar — and is a real window, so a click there landed on the
  pill instead of the app (macOS live run: 0 clicks reached a target under
  it; reproduced on Windows 11). Before every synthetic press, drag or scroll
  the pill now steps aside (`HIDE <ms>` on its stdin) and comes back by
  itself; double-click-to-stop is unchanged. Windows, macOS and Linux.
- **macOS: `window focus` focuses the process you asked for.** With two
  instances of one app (the user's Chrome and the agent's), focusing by
  pid, title or name could raise the USER's window and still say
  "Focused matching window." It now focuses by pid, matches titles only
  within that process, verifies what came to the front, and says which app
  did when it is not the requested one.
- **Linux: Esc in the pause prompt's reply box gives the keyboard back** to
  the user's window (Windows already did). macOS is unchanged for now: a key
  typed within milliseconds of Esc is sometimes lost there (#255, seen with
  synthetic input), and a fix waits for a measurement at human typing speed.
- **`copy_all_text` no longer highlights the page on Linux and macOS
  either.** It reads the document through accessibility (AT-SPI Text /
  AXStringForTextMarkerRange) — exact text, no keystrokes, nothing selected,
  the clipboard untouched — as Windows does since 1.5.18. With the caret in
  a text box on a web page, the whole page is read, not just the box.
- **macOS:** a locked screen says so on the OCR path (it read as
  "no_clickable_target"); a click on a sidebar label selects the row and is
  verified (System Settings "General" reported success and did nothing);
  incomplete reads are worded as such, not as timeouts; a modifier key on
  its own (`shift`) is a key press; after `zoom`, the reply says clicks stay
  in full-screenshot coordinates and gives the conversion; `space:"screen"`
  is documented as points on macOS.

### Security

- **`find` results are wrapped as untrusted screen content (#248)** — they
  were rewritten by the compact surface ("mouse_down" on a page read as a
  tool call) and not marked as data.
- **`smart_type` puts the user's clipboard back after pasting (#243)** — a
  typed password stayed on the clipboard.
- **Pasting waits for the paste to land before the clipboard is put back**
  (`type_text`, `smart_type`, the agent's `type`). The restore ran a fixed
  100–150 ms after Ctrl/Cmd+V; a busy app that read the clipboard later
  pasted the user's own clipboard instead. The focused field is now watched
  for the text (up to 1 s; a field that reports no value, or one that never
  changes, gets 400 ms).

## [1.5.19] - 2026-10-19 — typing never pastes the user's own clipboard

### Security

- **Typing never pastes the user's own clipboard.** `type` / `type_text` /
  `smart_type` type by writing the text to the clipboard and pressing
  Ctrl+V. On Windows the clipboard write is a fresh PowerShell with a 2 s
  budget whose failures were ignored, so on a busy machine Ctrl+V pasted
  whatever the user had copied — seen live: typing a URL + Enter into
  Edge's address bar submitted the user's clipboard as a web search, twice.
  Every paste path now reads the clipboard back first and pastes only when
  it holds the text; otherwise it types the text key by key and says so.

## [1.5.18] - 2026-10-19 — "Something else" on the pause prompt; copy_all_text without Ctrl+A; tool annotations

### Added

- **"Something else" on the pause prompt.** When the agent pauses for you
  (blue glow), the prompt now has a third button between Resume and End
  task: type an answer instead of doing the step — "use the test account
  instead", a code, a change of plan — and press Enter. The agent continues
  from what you wrote. The prompt takes the keyboard only after your click
  on "Something else"; Esc goes back. Windows, macOS and Linux. Over MCP,
  `pause_for_user` returns `{status:"replied", reply}`; `POST /resume`
  accepts `{reply}`.
- **MCP tool annotations** (title, read-only, destructive, idempotent,
  open-world hints) on every tool — the 7 compound tools explicitly, the
  granular ones derived from their safety tier.

### Changed

- **`window` and `system` describe every action**: when to use them rather
  than the other tools, which parameters go with which action, what changes
  the system (`close` can lose unsaved work and needs confirmation,
  `relaunch_with_cdp` restarts the app, `clipboard_write` overwrites the
  clipboard, `report` sends nothing) and what comes back. `accessibility`
  documents its aliases and the shape of what `read_tree` / `find` return.
- **Catalog size, measured:** the 7 compound tools are about 7,000 tokens of
  `tools/list` (schemas included) and the granular surface about 20,000.
  The README, site and skill said "~1,500 tokens, ~12× smaller".

### Fixed

- **`copy_all_text` no longer highlights the page (Windows).** It read
  pages with Ctrl+A / Ctrl+C, so every page an agent read stayed selected.
  It now reads the document's text through UI Automation (TextPattern, what
  a screen reader reads): exact text, no keystrokes, nothing selected, the
  clipboard untouched. Select-all remains only as the fallback where no
  document can be read (and still never in an editor or a list, #249).

## [1.5.17] - 2026-10-18 — non-ASCII typing and pasting on macOS; copy_all_text never selects an editor

### Fixed

- **macOS: text outside ASCII is typed as itself (#242).** System Events'
  `keystroke` types key code 0 ("a") for any character the keyboard layout
  has no key for, so "café 日本語" came out as "cafa aaa" — and every tool
  reported success. Typing that does not paste (the `type` fallback,
  `set_field_value`'s keyboard fallback, find-and-replace, the Spotlight
  launch, `key_press "é"`) now sends such text through the accessibility
  helper as Unicode key events. Without the helper it is refused with an
  explanation instead of typed as "a"s; a non-ASCII key with modifiers
  (`cmd+é`, which pressed ⌘A) is refused. ASCII typing is unchanged.
- **macOS: pasted text outside ASCII no longer comes out garbled.**
  `pbcopy` / `pbpaste` encode by the locale, and clawdcursor started by an
  app (the Claude desktop app) has none, so they used MacRoman: `type`,
  `type_text` and `smart_type` pasted "café 日本語" as "caf√© Êó•Êú¨Ë™û"
  while reporting success, and restoring the user's clipboard turned CJK
  into "?". Both now run with a UTF-8 locale.
- **`copy_all_text` no longer selects an editor's content or a list (#249).**
  It pressed Ctrl+A on whatever had focus and left it selected: in an
  editor (Notepad, Word, VS Code, a form field) the agent's next keystroke
  replaced the whole document; in a mail list or file view every item was
  selected. It now presses select-all only on page content: with focus in
  an editable field, an editor document, a list/tree/table, or an Electron
  app that won't say what has focus, it returns the window's accessibility
  text instead. After a select-all copy the result says the content is
  selected. Verified live in Edge (caret in a text box: untouched; page:
  copied exactly).

## [1.5.16] - 2026-10-16 — pause for the user at a roadblock; blind mode on every OS

### Changed

- **OCR is warm, on every OS.** It spent ~95% of its time starting a process,
  not recognizing text. Measured on a 3840×2400 screen:
  - Windows: the recognizer now stays loaded in the PowerShell bridge
    (loaded ahead of the first read). Full screen 1.2–1.8 s → ~0.54 s; one
    window ~0.8 s → 55–85 ms. Same results as before, word for word; the
    one-shot script remains the fallback if the bridge is down.
  - macOS: the Vision script is compiled once into a cached binary
    (`~/.clawdcursor/bin`) instead of being re-interpreted on every read; the
    interpreted script is the fallback while it compiles or if `swiftc` is
    missing.
  - Linux: unchanged (tesseract is already a process per read); use
    `scope:"window"` below to read less.
- **`getActiveWindow` is ~10× faster on Windows** (200–400 ms → ~20 ms): the
  bridge reports the focused window's own bounds instead of the adapter
  enumerating every window to look it up. It is also now the window that has
  focus, not the first window of the same process, and unnamed windows get
  real bounds. It runs before nearly every click and key press.

### Added

- **Pause for the user at a roadblock, then continue.** A sign-in, a 2FA code,
  a CAPTCHA, or a step the agent may not take no longer ends the task with the
  agent confused. The run pauses, keeping its history: the glow turns blue and
  the pill says what to do, with **Resume / End task**. After Resume the agent
  re-reads the screen and carries on from where it is.
  - Built-in agent: new `ask_user` tool. `give_up` and the repeat guard now
    pause instead of failing. Paused time doesn't count toward the 12-minute
    task limit. No answer in 15 min (`CLAWD_PAUSE_TIMEOUT_MIN`) ends the task.
    Confirm-tier actions (Send, Delete…) are still refused as before; if that
    blocks the task, the agent pauses so the user can do that step.
  - Outside agents: `system pause_for_user` (bounded wait; re-call to keep
    waiting). A delegated `task` reports `{status:"paused", waitingFor}`, and
    `task {action:"resume"}` resumes it.
  - Also answerable with `clawdcursor resume [--end]`, `POST /resume`, or the
    dashboard, whose pause banner now has working Resume / End task buttons.
  - `CLAWD_NO_PAUSE=1` restores the old fail-fast behaviour (CI, unattended
    runs). Nothing reads the screen while paused.
  - Only the person at the machine confirms a pause. An AI calling
    `task {action:"resume"}` resumes it as unverified, and the agent is told
    the user did not confirm it on screen. The pill shows the message as
    "The agent says: …", so injected page text can't pass for clawdcursor's
    own instructions.
- **`clawdcursor versions`, and the same list in `clawdcursor doctor`:** every
  copy of clawdcursor on the machine with its version: the global install,
  Claude Desktop extensions (including the Microsoft Store build's folder), the
  Claude Code plugin's pinned version and npx's cache. Old copies are flagged
  with the fix for each. The website installer only updates the global copy, so
  an old Desktop extension used to go unnoticed.
- **The installers say what they did.** "Updated 1.5.12 → 1.5.15" (or
  "installed", or "already the latest"), a reminder to restart editor and Claude
  sessions, and the list of other copies. On Windows they warn when open
  sessions are using the global copy (the cause of `EBUSY` failures) and explain
  that error if it happens.
- **The on-screen overlay (glow + pill) now works on macOS and Linux**, not
  only Windows, and the glow covers every monitor, not just the primary one.
  - macOS: `scripts/mac/overlay.swift`, compiled once into `~/.clawdcursor/bin`
    (needs the Xcode Command Line Tools, like the OCR helper).
  - Linux: `scripts/linux/overlay.py` (GTK 3 via python3-gi, already needed for
    the accessibility bridge). X11, or Wayland through XWayland. With a
    compositor the glow fades in from the edges; without one it is a thin solid
    border. Clicks pass through the glow on every OS.
  - Where the overlay can't run, nothing is drawn and pauses fall back to the
    old fail-fast behaviour.
- **`system ocr scope:"window"`** reads only the focused window: ~80% fewer
  words (39 vs 486 on the test screen), faster, and it does not read other
  apps' text. The default stays the whole screen — the focused window can be
  the agent's own host app.
- **Thin accessibility trees are no longer mistaken for empty ones.** Chromium
  / Electron apps build their page tree only after a client asks for it, and
  it arrives ~1.5–2.5 s later: a plain Electron window read 6 elements and
  none of the page at first, then 14 with all of it. `read_tree` and
  `compile_ui` now wake the app (macOS: sets the per-app
  `AXManualAccessibility` switch) and keep reading for up to 3 s until the
  tree fills in, noting when they did. One wait per app per 5 minutes (also
  when the app cannot be identified), so a genuinely sparse app (canvas, game)
  is not slowed down again. `CLAWDCURSOR_WAKE_BUDGET_MS=0` turns the wait off.
- The thin-tree guidance now says that Electron/Chromium apps launched with
  `--force-renderer-accessibility` expose the whole page — required on Linux,
  where nothing enabled after launch (including AT-SPI's own switch) exposes
  a Chromium page.

### Fixed

Blind mode (accessibility first, no screenshots), from live tests on a Windows 11
VM and an Ubuntu 24.04 VM:

- **Windows: classic controls were reported as blank "Pane"s.** Windows' UIA
  client loads the Edit/Button/ComboBox type providers once, on first need, and
  that load failed when the bridge's first UIA call came from script code —
  almost every start. Text boxes, buttons and combo boxes then had no type, no
  value and no Invoke, so `set_value`, `invoke` and `smart_type` failed on them.
  The bridge now registers the providers at startup.
- **Windows: the open dialog is what gets read.** `compile_ui` / `read_tree`
  read the app's main window even while a Save As or error box was in front;
  they now read the foreground dialog of that app. `window list` includes owned
  dialogs, and `window focus` finds them.
- **Windows: no more 10 s stall** when invoking a button that opens a modal box
  (Save → "replace?"): the press runs on a worker and the call returns after
  ~1.2 s saying a dialog probably opened (Save-As flow: 10.5 s → 2.2 s).
- **Windows: the right field by name.** "File name" no longer matches a column
  header; value reads and writes prefer the edit over its label; the file-name
  box is filled by typing so the dialog actually takes the new name; control
  type filters accept any spelling (`MenuItem`, `menu item`…).
- **`smart_click "Save"` clicks the Save button,** not the "Save as" title: a
  standalone word beats the same word inside a longer phrase.
- **Content below the fold is readable blind.** `read_tree` lists scrolled-out
  elements after the visible ones (marked offscreen) and pages with
  `offset`/`limit`; `compile_ui` shows them in an OFFSCREEN section;
  `list_children` works when the parent has no on-screen bounds. Settings →
  About now reads "Windows 11 Pro, 25H2" without guessing names.
- **`copy_all_text` in Settings-style (UWP/XAML) windows:** 13.4 s and nothing
  → 1.1 s, falling back to the window's accessibility text (and saying so).
- **No false success from OCR clicks on running text.** When the only match is
  a word inside a sentence and nothing changes after the click, `smart_click`
  reports "not confirmed — that is text, not a control".
- **`state` reports checked / unchecked** for checkboxes and toggles.
- **`set_value` types into fields that have no settable value, on every OS**
  (Chrome text fields on Linux, Win11 XAML composites), and only after the
  field was focused or located. It never types into whatever has focus.
- **`find_field` with a multi-word purpose** ("file name") prefers the whole
  phrase ("File name:") over a field matching one word of it (the file list's
  "Name" column). Trailing colons on labels no longer cost the exact match.
- **`smart_click` says why OCR didn't help** (engine unavailable, failed, read
  nothing, or read N words with no match), and a click on running text that
  changed nothing is reported as performed but unconfirmed, not as an error,
  so an agent doesn't click a toggle twice.
- **Windows: an earlier still-running click that failed later** is reported
  on the next invoke instead of being lost.
- **Windows: focusing a window no longer un-maximizes it.** Every focus
  (window focus, raising the target before a click) ran `ShowWindow(SW_RESTORE)`,
  which shrinks a maximized window to its normal size. A maximized window is
  now shown with `SW_SHOWMAXIMIZED`; normal and minimized windows behave as
  before. The Alt-key fallback for Windows' foreground lock also loads the
  library it needs, so it no longer fails silently.
- **`get_value` reads the field, not a same-named label** ("City" = "City").
- **OCR clicks never hit another app on a partial match.** `smart_click "1"`
  in Calculator clicked the "14" of the menu-bar clock on a Mac and opened
  Notification Center. Short and numeric targets now need a whole-token match,
  and with a `processId` (or the agent's working window) a match outside that
  window is refused, not clicked with a warning. The window check also compares
  in the same coordinate space on Retina screens.
- **Multi-word OCR targets survive one misread word** ("Make … Text"), and a
  clear miss fails fast instead of a 24 s `deadline_exceeded`.
- **`smart_type` replaces a field's text by default** (`mode: "append"` to
  add); in the macOS Save panel it typed after the preselected base name
  ("blind-note.txt.txt").
- **`compile_ui` accepts `processId`** and reads that app's window; OCR
  coordinates from it, and from the agent loop's `smart_click` / `read_text`,
  are screen coordinates (points on macOS), not physical pixels.
- **The overlay shows for what an action does.** `accessibility invoke` /
  `set_value` (a tier-0 compound) never lit it, while reads on `system` / `task`
  / `window` (tier-1 compounds) did, e.g. polling `task status`.
- **HTTP `/mcp` works with standard MCP SDK clients.** Every request after the
  first failed with "Already connected to a transport"; each SDK session now
  gets its own server, and one-shot posts (dashboard, curl, CLI) still work.
- **`clawdcursor task "…"` and the dashboard work against a `--compact`
  daemon** (they called granular tool names it doesn't serve).
- **The session log records refused and consent-blocked calls,** and counts
  `batch` steps individually.
- **`open_app Settings`: 10–17 s → ~5 s** (launched directly instead of after a
  failing launcher and a Start-menu search).
- **No false "FOCUS NOT CONFIRMED" warning** for clicks on clawdcursor's own
  never-focused overlay.
- **Linux: `invoke` by name picks what you can see.** It took the first match
  in tree order — a hidden 0×0 toolbar "Save" instead of the dialog's — and
  reported success. Visible matches in the active window now win; a match that
  only exists hidden is refused.
- **Linux: text fields and the Calculator display read empty.** PyGObject's
  Text interface clashed with an old method name; text is now read through the
  interface explicitly.
- **Linux: `focused` returned another app's element,** and a window without a
  process id made `read_tree` read a different app. Both are scoped to the
  foreground app / window now.
- **Linux: `smart_read` no longer claims accessibility is unavailable,** and
  the tree lists visible elements first (closed menus and nameless rows last;
  GTK4 positions corrected).
- **`open_app` says what really happened.** "Opened" with the window, or
  "Started … no window yet, do not launch it again" while a slow app loads, or
  an error when nothing started — never "Launched" with nothing on screen.
  Linux resolves app names through installed `.desktop` entries
  (calculator → gnome-calculator).
- **`batch` accepts `args` and `arguments`** for each step, on both the MCP
  and the agent-loop batch.
- **`accessibility find_field` works on the compact surface** (every OS). Its
  free-text `purpose` had inherited `compile_ui`'s `purpose` enum, so every
  call failed validation. A test now checks every compound action's params.
- **Linux: window positions under openbox / framed WMs** come from the real
  client geometry (wmctrl counted the frame twice), so element refs in dialogs
  are no longer rejected as "off the active window".
- **Linux: two windows with the same title** (e.g. xcalc and GNOME Calculator,
  "Calculator") can't be confused: a window without a pid is never scoped to
  another window's app.
- **Linux: the agent's own Chrome is accessible** (`--force-renderer-
  accessibility` on its launch; the user's browser is untouched) and shows as
  `chrome`, not its rewritten command line.
- **`open_app` recognises a new window without a pid** as the launched app
  (xcalc: 8 s and "no window" → 0.3 s, opened).
- **OCR click targets: rows no longer merge** (tesseract's sparse mode put every
  word on "line 1", so a click could land between two rows) and a 2-letter
  fragment no longer matches a longer target.

- **macOS Retina: clicks landed 2× off again (#154), in `agent` and `mcp` modes
  alike.** The NSScreen probe behind `getScreenSize()` used `size of frame`,
  which throws on macOS 26 (an NSRect bridges into AppleScript as a nested
  list, not a record). The error was swallowed, the logical width silently fell
  back to the physical width, `dpiRatio` became 1 and the mouse scale was
  physical/1280 (3.5 on a 4480×2520 panel) instead of logical/1280 (1.75).
  Measured on a 2× MacBook display: `image (681,43) → screen (2384,151)`, past
  the 2240-pt edge. The same bug made `list_displays` report `dpiRatio: 1`,
  and `NativeDesktop` had a twin on its normal (screenshot-helper) path:
  `connect()` returned before its DPI probe, so `getDpiRatio()` stayed 1 —
  `system ocr` / `ocr_read_screen` returned physical pixels labelled as screen
  coordinates (so `space:"screen"` clicks from OCR missed), `smart_click`'s OCR
  fallback clicked physical pixels, and `scope:"window"` OCR cropped half the
  window. One shared probe (`src/platform/mac-screen.ts`) now reads the frame
  by list index plus `backingScaleFactor`, and is used by the adapter, the
  helper path and the nut-js fallback alike. The v1.5.0 fix had only ever been
  exercised against pinned fixtures;
  `mac-screen.test.ts` runs the real script on a Mac and
  `scripts/verify-macos.mjs` checks the resulting geometry.
- **macOS `window list_displays` never enumerated monitors.** Its AppleScript
  did not compile (`(s as any) = primaryScreen`, -2741), so it always fell back
  to a single display. `NSScreen.screens` index 0 is the primary; each screen
  now reports its own `backingScaleFactor`.
- **The accessibility wake never fired on macOS.** `enable-accessibility.jxa`
  passed `$.kCFBooleanTrue`, which the JXA bridge exposes as an opaque `Ref`,
  so every `AXManualAccessibility` set returned `kAXErrorFailure` (-25200) —
  on Claude Desktop and on a cold Discord alike. Passing an `NSNumber` works: a
  cold Discord goes from 191 to 1,082 AX nodes within a second. Known
  limitation, tracked separately: the JXA / System Events walk behind
  `read_tree` still reads only a sliver of Chromium / Catalyst apps (Claude
  Desktop 15 of 1,119 AX nodes in 11 s; Discord 13 of 1,082; Freeform 0 of
  549) and hits its 12 s timeout, so a woken tree is mostly invisible to it.
- **The wake budget is wall-clock.** It counted only the pauses between
  re-reads, so on macOS, where that walk takes ~10 s per read, "up to 3 s"
  became 41 s. Slow reads now count against the budget (one re-read is always
  attempted).
- **`scripts/verify-macos.mjs` reported false results.** The compiled-vs-
  interpreted OCR check compared raw JSON — Swift dictionaries serialize in a
  random key order per process, while the words and boxes were identical (the
  Swift script now emits sorted keys as well); the Screen Recording probe
  called `$.CGPreflightScreenCaptureAccess`, which JXA does not bridge, so it
  threw and reported "not granted" on a Mac that has the permission, skipping
  the live-OCR check; and the Electron-wake check passed on a set that had
  failed. It now asks the native `permission-check` helper, counts AX nodes
  through the AX C API before and after the wake
  (`scripts/mac/ax-node-count.swift`) so the wake is judged independently of
  the tree walk, and checks the Retina geometry and `listDisplays()`.

macOS reads that failed and said nothing, from a blind test on a real Mac (macOS 26.5,
M1 iMac, no screenshots):

- **`window list` said "Windows (0)" with 15 windows open, and `read_tree` said
  "empty a11y tree — app may be custom-canvas" for TextEdit, Calculator and
  Safari.** Both were timeouts turned into empty answers: the osascript behind the
  window list takes 9–11 s against an 8 s limit, a tree walk 12–25 s against 12 s,
  and the adapter swallowed the error. Reads now go through a small compiled Swift
  helper on the accessibility API (`scripts/mac/ax-helper.swift`, built once into
  `~/.clawdcursor/bin` in about 3 s, only where the Command Line Tools exist; the
  first call waits for the build, and a Mac without them is never shown the
  "install developer tools" dialog). Same calls, same Mac, minutes apart:

  | call | before | after |
  |---|---|---|
  | `window list` | 9.0–11.2 s, "Windows (0)" | 0.37 s, 22 windows |
  | `read_tree` TextEdit | 24.9 s, "empty tree" | 0.07 s, 11 elements |
  | `read_tree` a Safari page | 24.8 s, "empty tree" | 0.15 s, 403 elements |
  | `find` buttons in TextEdit | 9.2 s, nothing | 0.1 s |
  | `window active` | 1.0 s | 0.05 s |
  | `read_tree` Calculator | 24.8 s, "empty tree" | 0.15 s, 35 named elements |

  A timeout, a hung app or a locked screen is now an error that says so, never an
  empty answer; an app that stalls shows as "(not responding)" and costs only its
  own 1.5 s. WebKit and Electron helper processes (`Safari Web Content`, …) are not
  apps and are not listed. Without the helper (no `swiftc`, or `CLAWD_NO_MAC_AX=1`)
  the old osascript scripts still work, now with limits that fit their real speed
  (window list 11.8 s → 17 windows, not zero).
- **`window active` and `smart_click` used the wrong window.** The active window was
  the biggest window of the frontmost app ("Untitled 4") while you typed in the
  small main one ("Untitled 7"), and `smart_click`'s ctx.a11y path took the first
  window of the frontmost *process* — hence the false "matched outside focused
  window" warning on menu-bar items. It is now the app's focused (else main)
  window, in the adapter, in the legacy `AccessibilityBridge` and in the osascript
  fallback.
- **SwiftUI controls with only an `AXIdentifier` could not be found or invoked.**
  The identifier is now read as `automationId` (and names a control that has no
  label), so `invoke {automationId:"One"}` and `find {automationId}` work on the
  macOS 26 Calculator: `find` 73 ms, `invoke` 246 ms (they used to miss). `find_element`
  passes `automationId` to the adapter instead of filtering a capped result afterwards.
  `invoke` with nothing to aim at (no name, controlType or automationId) is refused;
  `invoke-element.jxa` pressed the best-scoring button in the window.
- **`open_app` said "Could not confirm … no window appeared" for apps that had
  launched** (3 of 3 in the blind test, ~26 s each), then typed the app's name into
  Spotlight. The launch is now confirmed from the process (NSWorkspace) and its
  windows instead of a diff of the slow window list: a cold Calculator is
  `Opened "Calculator" (pid=…, window="Calculator")` in 0.84 s; an app that is up
  but has no window yet is reported as still loading. Spotlight is only used when
  the app never appeared.
- **A system dialog or the lock screen owned the keyboard while every tool said OK.**
  System Events keeps naming the app behind a permission prompt, an auth sheet or
  the lock screen as frontmost; NSWorkspace knows better. `type` and `key` now refuse
  while one of those owns the keyboard (a stray Return could press "Allow"), naming
  the dialog and how to answer it (read its buttons with `processId`), and
  `window active` shows it. Spotlight, the Dock, Control Center and clawdcursor's
  own overlay are not treated as dialogs. `CLAWD_NO_MAC_AX=1` switches the guard off
  together with the helper.
- `scripts/verify-macos.mjs` now compiles and times the helper, compares its window
  list with the old script's (nothing missing, same geometry) and reads a live tree;
  `mac-ax-live.test.ts` drives a throwaway AppKit app (identifier-only buttons, a
  secure field, two windows, a frozen process) with `CLAWD_LIVE_MAC_TESTS=1`.
- Hardening from an independent review of the helper, each reproduced on the Mac
  first: every accessibility call is bounded by one timeout (the per-app setting
  never reached a window's or a control's own calls); a button whose action opens a
  modal panel is reported as *pending*, not as a failed click, so callers stop
  clicking it again; a value that starts with `--` is a value (`set-value "--- notes"`
  wrote an empty string and said success); `find` / `invoke` match the label the
  tree shows (text that is a child of the control) and refuse to act on a partial
  match like "Save As…" for "Save" when part of the window did not answer; a subtree
  that did not answer is reported as PARTIAL instead of vanishing, an unreadable
  window is an error, and a hung app is a timeout, not "no elements found". One
  transient failure of the helper no longer pushes the whole session onto the slow
  osascript path (retried after a minute); a launcher's panel (Raycast, Alfred) is
  typed into, not mistaken for a system dialog. On the osascript path, secure-field
  values are no longer returned by `find` / `invoke get-value` / the focused element,
  the focused window (not the main one) is preferred like the helper does, and a
  locked screen is reported instead of System Events' empty answers. `read_screen`
  prints "(window list failed: …)" instead of "(no windows found)" when the list
  failed.
- **Focusing a window on macOS never changes its size, zoom or full-screen state**
  (Windows' focus un-maximized windows; this was checked, pinned by a test, and
  confirmed on a real zoomed window), **and now brings a minimized window back**
  — clearing "minimized" returns it at the size it had. With no title given, focus
  prefers a window that is on screen over one you put away.
- **A Mac without the Xcode Command Line Tools** (no `swiftc`, so no fast helper)
  keeps working through the osascript path, and says how to get the fast one: its
  timeouts and errors end with "run `xcode-select --install`", an identifier-only
  `find` reports that it cannot search by identifier there instead of "no elements
  found", and `clawdcursor doctor` shows the helper's state (built / builds on first
  use / needs the Command Line Tools / switched off).
- **Upgrade walls are a roadblock (#239).** A click on `Upgrade`, `Subscribe`,
  `Start (a / your) (free) trial`, `Billing`, a payment method or "Add credit
  card" now needs confirmation, like Pay / Checkout. Page text such as
  "Subscriber count", "Unsubscribe", "Upgrade guide" or Trello's "Add a card"
  stays ungated, and typing the words is never gated. The agent prompt, the MCP
  instructions, `pause_for_user` and the skill say it: at a plan limit or upgrade
  wall, stop, quote the blocking text and ask the user; never click Upgrade /
  Subscribe yourself.
- **No "Sign in to Chrome?" bubble in the agent's browser (#236).** A fresh
  agent profile could open with a focused sign-in bubble that swallowed
  keystrokes, one click away from signing the automation profile in to your
  Google account. Before launching its own browser, clawdcursor now writes
  `signin.allowed` and `signin.allowed_on_next_startup` = false into
  `~/.clawdcursor/cdp-profile/Default/Preferences` (other prefs are kept; the
  second key is the one Chrome reads at startup). Checked on Chrome 155 and Edge:
  both report sign-in disallowed after launch. Your own browser is never touched.
- **macOS: the page of clawdcursor's own Chrome is visible to accessibility
  (#234).** `read_tree` / `find` saw only the window's toolbar and tab strip:
  Chromium on macOS builds the page tree only when asked, and the wake never
  fired because a browser's own UI (~59 elements) is not a "thin" tree. The agent
  browser now starts with `--force-renderer-accessibility` on macOS as on Linux
  (Windows stays on demand: Chromium turns UIA on when a client asks). The wake
  also treats a browser whose tree has no web area, or an empty one, as asleep,
  so other Chromium browsers wake too. Browser detection now recognizes macOS app
  names ("Google Chrome", "Microsoft Edge", "Brave Browser").
- **The blind hint points at the browser tools for clawdcursor's browser (#235).**
  An empty `accessibility find` / `read_tree` on the browser clawdcursor is
  attached to over CDP used to suggest OCR and "restart it with
  --force-renderer-accessibility". It now leads with `browser page_context` /
  `read_text` / `click`, and for clawdcursor's own browser says not to restart
  it. The CDP DOM fallback of `find` honours `processId`: scoped to the CDP
  browser's process it answers even when another window is in front, and it
  never answers for a different process. Unscoped queries keep the
  focused-window title check, and now also work for macOS browser names.
- **The pause prompt makes a sound, and its state is readable (#237).** A user
  not looking at the screen never knew it was their turn. When the paused pill
  appears it now plays a short system sound: Windows' Asterisk sound, macOS's
  "Glass" (a beep if it's missing), and on Linux `canberra-gtk-play -i
  dialog-information` or the display's beep. `CLAWD_PAUSE_SOUND=0` turns it off.
  `task {action:"status"}` / `agent_status` documents its `pause` field and adds
  `overlay`: `{mode:"hidden"|"running"}` or `{mode:"paused", message, since}`,
  so a watcher no longer has to tell the two pill processes apart. The paused
  pill also carries `--paused` in its command line.
- Fixes from a second independent review of the helper, each reproduced on the Mac
  first (and the tests failing against the old helper):
  - **A slow Mac no longer makes healthy apps look hung.** When the window list's 4 s
    budget ran out, the apps it had not reached were reported as bounds-0
    "(not responding)" windows and their real windows vanished with no sign the list
    was cut short. They are now named as not read: `window list` and `read_screen`
    say the list is PARTIAL and which apps are missing, and a list that read nothing
    is a timeout error. A real accessibility timeout still shows "(not responding)".
  - **A click on an app that froze while the click ran is a timeout**, not "pending"
    ("… stopped responding while the click was running — it may or may not have been
    performed", and to look at the screen before retrying). "Pending" is kept for a
    button that opens a modal panel, which keeps answering.
  - **Typing into a launcher or password-manager popover works again** (Raycast,
    Alfred, 1Password Quick Access are modal dialogs of an accessory app). Only
    permission, Gatekeeper and authentication prompts — a known system bundle, or the
    system-dialog role — still refuse `type` / `key`; a modal dialog of any other app
    is typed into with a warning in the log. Escape is always sent: it cancels, it
    never answers "Allow". `open_app`'s Spotlight fallback still leaves a system
    dialog alone, Escape included.
  - **`find {automationId}` is exact.** "savebutton" used to find "saveButton" and
    then print nothing, because `find_element` filters the reply with `===`.
  - **`invoke` by controlType alone no longer presses the first Button.** Click,
    toggle, select, expand and collapse need a name or automationId;
    `set-value` / `focus` / `get-value` by controlType alone act only when exactly one
    element has that role, and otherwise list the candidates.
  - clawdcursor's own overlay no longer appears in window lists.
  - Typed text, names and identifiers go to the helper on stdin instead of argv,
    where any process could read them with `ps` while the helper ran.
  - `verify-macos.mjs`: on a Mac where the old osascript window list fails or takes
    over 90 s, the helper's check no longer fails for lack of anything to compare
    with; speed alone decides.
- A review of those fixes found more, again reproduced first:
  - **`open_app`'s Spotlight fallback typed into a modal dialog of another app.** Once
    that case became a warning instead of a refusal, the fallback's own keystrokes
    (Escape, Cmd+Space, the app name, Return — which presses the dialog's default
    button) went into it. The launch fallback now refuses on any dialog that has the
    keyboard and says whose it is; only an agent that asks to type there does.
  - **A refusal is no longer routed around.** The osascript fallback now refuses an
    aim with no name too (it cannot tell that a role is unique, so `set-value` wrote
    into the first field); the helper marks its refusals (`refused`), and
    `set_field_value` — both the MCP tool and the agent's — stops there instead of
    clicking the widest field and typing into it.
  - **The reason reaches the agent.** The agent loop shows `data.error`; the Mac
    adapter returned it top-level only, so "matches 2 elements: …", "secure text
    field" and the rest all read "element not found or not actionable".
  - **"The action may already have happened" is said only when it may have.** A
    timeout while still searching, or checking that a role is unique, pressed nothing.
  - `focus_window` by process name works for an app the window list did not reach
    (the old "(not responding)" placeholder made it work by accident).
  - A lone surrogate in typed text no longer makes the helper reject the whole
    request; a name or identifier of only spaces is no name; identifiers are
    compared byte for byte (NFC and NFD forms of an accented id are different ids,
    as in the caller's own filter); the older `smart_*` path can set a field to "".
- **Typing on macOS: one keyboard guard for every path, and the typed text off `ps`.**
  - `smart_type` and the older agent pipeline typed through a second macOS keyboard
    (`NativeDesktop`) that never asked who owned the keyboard, so with a permission
    prompt up a Return could still press "Allow" while the tool reported success.
    Both keyboards now ask the same guard (`src/platform/mac-keyboard.ts`); checked
    through the built MCP server against a dialog with the system-dialog role:
    `type`, `key Tab` and `smart_type` are refused, a bare `Escape` goes through.
  - The text being typed no longer appears in `osascript`'s arguments, where any
    process on the Mac could read it with `ps` for as long as the call ran: the
    AppleScript program is sent on stdin (typed text, single characters, held keys).
  - When a modal dialog of another app has the keyboard (a launcher, a password
    manager, an app's own "Delete everything?" box) the keys are still sent, as
    before, but the tool result now says whose dialog got them instead of only
    logging it.
  - A refused paste (`type`, `type_text`, `smart_type`) puts the user's clipboard
    back; the text that was to be typed — a password, say — used to stay on it.

## [1.5.15] - 2026-10-08 — multiple monitors in any layout; clicks hit the window you see

### Added

- **Multiple monitors, any layout.** clawdcursor no longer assumes one
  screen. It reads the real layout from the OS — every monitor's position
  (left of / above the primary means negative coordinates), size and its own
  scaling — and adapts:
  - Windows: the pointer reaches every monitor. nut-js can only address the
    primary display, so clicks, moves, drags and scrolls are placed through
    the PowerShell bridge under per-monitor DPI awareness, in physical
    desktop pixels (the same space accessibility reports).
  - `computer screenshot` shows the monitor clawdcursor last worked on (a
    click, a focused or launched window — however it was named), else the
    primary; `display:N` picks one. On a
    multi-monitor desktop the reply names the other monitors. Coordinates
    read off a screenshot of any monitor map back onto that monitor.
  - `window list_displays` reports each monitor's physical bounds and scale.
  - Accessibility positions are exact on every monitor, including one whose
    scaling differs from the primary's (a 225% laptop beside a 100% monitor
    reported an 820×620 window as 364×276, so `space:"screen"` clicks
    missed).
  - OCR reads the monitor clawdcursor is working on (it always read the
    primary). `ocr_read_screen` returns screen coordinates on every OS
    (logical points on macOS) and says to click them with `space:"screen"`
    instead of dividing by a scale factor.
  - Linux: `display:0` crops to that monitor when it is not the primary;
    macOS: `display:N` for a non-main display says it is not supported yet
    instead of labelling the main display's image as display N.
  - `focus` treats a window as on-screen when it overlaps any monitor (it
    used to minimize / snap windows on a monitor left of or above the
    primary).
  Linux X11 already spans all monitors (one root window) and gains
  `display:N`; on macOS the pointer already spans displays, screenshots stay
  on the main display for now.

- **Session log: see what an agent actually did.** Each MCP session writes a
  small local log (`~/.clawdcursor/sessions/`, last 50 kept): tool, action,
  whether it was a blind read (accessibility / text), a screenshot, an action
  by name or by coordinates, the outcome (`empty` / `timeout` / `partial` /
  `ok`), timing and the host's name. Never typed text, clipboard, element
  names, window titles, URLs or coordinates. Off with
  `CLAWDCURSOR_SESSION_LOG=0`.
- **One-step reports.** `clawdcursor report` now reports on the latest MCP
  session (it only knew agent task logs, which MCP users never have), and an
  agent can call `system report` with a note. The report server is
  unreachable, so both save the full report locally and open (or print) a
  prefilled GitHub issue — the user reviews it and submits; nothing is sent
  automatically.
- **Blind-first nudge.** After 3 screenshots in a row with no text or
  accessibility read in between (and every 5th after), the screenshot result
  adds one line naming the exact, cheaper path (`compile_ui` / `smart_read`,
  `copy_all_text`, act by name).

### Fixed

- **Windows: clicks could raise the window BEHIND the one you see** — on any
  setup, one monitor included. Before a click clawdcursor brings the window
  under the pointer forward, asking `WindowFromPoint`. It was declared with
  two ints instead of a `POINT`, which on 64-bit Windows drops the y
  coordinate, so every hit-test looked at the TOP ROW of the screen: with a
  maximized window behind the target (a browser, Settings), that window was
  raised and took the click. Declared correctly now; when the hit is a
  DWM-cloaked window it falls back to the top visible window at the point.
- **Windows clipboard reads mangled non-ASCII text** (`café — ✓ 日本` came
  back as `caf? - ? ??`): PowerShell's stdout codepage. `clipboard_read` and
  `copy_all_text` now read UTF-8 exactly.
- **`copy_all_text` refused GUI windows owned by PowerShell / cmd** (e.g. a
  WinForms tool): the terminal guard now checks the window class on Windows
  — a real console window is refused, a GUI window is not.

- **Tests no longer write to the user's real `~/.clawdcursor/logs`**
  (`CLAWDCURSOR_LOG_DIR`; the suite points it and the session log at a temp
  folder), and never start the real PowerShell bridge (which moves the real
  pointer and captures the real screen) unless a test mocks it.

### Security

- OCR temporary screenshots are created owner-only and exclusively
  (CodeQL `js/insecure-temporary-file`).
- Dependencies: `qs` 6.16.0, `body-parser` 2.3.0 and `@hono/node-server`
  1.19.17 (bundled into the CLI); dev tooling `vitest` 4.1.11
  (GHSA-82fw-gwwq-j7x9), `eslint` 10.12, `typescript-eslint` 8.71, `tsx`
  4.23; the release workflow uses `actions/setup-node` v7.

## [1.5.14] - 2026-10-07 — scrolling that moves; consistent window units; exact page text

### Added

- **`system copy_all_text` — read a page's exact text.** Select-all + copy,
  return the text, put the user's clipboard back. OCR misreads identifiers
  (`l`→`1`, `o`→`0`); this returns the real characters. Refuses in terminals,
  where Ctrl+C would interrupt the running program.

### Fixed

- **Scrolling barely moved on Windows and macOS.** The mouse library passes its
  amount straight to the OS, and the units differ: on Windows 120 is one wheel
  notch, so `scroll amount:3` was 3/120 of a notch (Notepad: 0 lines); on
  macOS it was 3 pixels; the compact path sent 3 units per tick (9 notches on
  X11). One tick is now one notch everywhere (Notepad: ~9 lines).
- **Window resize used different units from everything else.** On Windows the
  window list reports physical pixels but resize took logical ones, so
  1200×900 became 2700×2025 on a 225% display. Resize now takes the same
  screen units as `window list` and accessibility coordinates, and
  `space:"image"` accepts screenshot coordinates. Resizing a maximized window
  now un-maximizes it first (the window manager ignored the new width on
  Linux; Windows kept the maximized flag).
- **A resize aimed at a window that doesn't exist moved the front window.** A
  title or process that matched nothing fell back to whatever window was in
  front (Windows). It now fails, like minimize / maximize / close already did.
- **`smart_read` stalled 20 s on huge web apps.** The accessibility tree walk
  outran the bridge timeout and returned nothing. It now stops at an 8 s
  budget and returns a partial tree, marked PARTIAL.

## [1.5.13] - 2026-10-07 — choose dropdown values; faster cold start

### Added

- **`accessibility select` takes a `value`: choose an option inside a
  dropdown / list.** `select name:"Plan" value:"Pro"` expands the control,
  requires an option whose name matches `value` exactly (bridge name matching
  is fuzzy — "Pro" must never press "Profile"), selects it, falls back to
  pressing it, and reads the control back after each attempt. The reply says
  "verified", reports what the control shows instead, or says it couldn't be
  verified. Built from existing primitives, so it works the same on Windows,
  macOS and Linux. `get-value` now reads a combo box / list's selected item
  (UIA SelectionPattern; AT-SPI Selection on the combo or its popup menu).

### Changed

- **Faster cold start: the CLI ships as one bundled file.** A start used to
  load ~840 files (zod, ajv, semver, the MCP SDK, express…); on a cold Windows
  disk with on-access scanning that took 15–25 s and hosts dropped the server
  before it answered. `dist/surface/cli.js` is now an esbuild bundle; only
  native or self-locating packages (nut-js, sharp, playwright, clipboardy)
  load from `node_modules` — ~390 files at startup.

## [1.5.12] - 2026-10-06 — Claude Desktop extension; clicks land on target on any screen and host

### Added

- **Claude Desktop extension (`.mcpb`) — install with no terminal.** Every
  release now attaches `clawdcursor-win32.mcpb`, `clawdcursor-darwin.mcpb` and
  `clawdcursor-linux.mcpb` (stable links under `releases/latest/download/`).
  Open one and Claude Desktop installs and runs clawdcursor with its own Node.
  The install screen asks "Allow clawdcursor to control this computer", which
  is the one-time desktop-control consent (passed as `CLAWDCURSOR_CONSENT`;
  only `true`/`1` records it). Each bundle is built and smoke-tested natively
  on its OS in CI (`npm run build:mcpb`, `scripts/smoke-mcpb.mjs`).

- **Consent is asked in the app, not in a terminal.** On the first tool call
  without consent, clawdcursor asks the user through the host's own UI (MCP
  elicitation): "Allow clawdcursor to control this computer". Only the person
  can answer it, not the model. Accepting records consent and the call goes
  ahead; declining, or a host without elicitation, gets the usual
  `clawdcursor consent --accept` instructions. Asked at most once per server.

### Changed

- **Dependencies:** `@modelcontextprotocol/sdk` ^1.32.1 and `sharp` ^0.35.5
  (patched releases for two high advisories: an OAuth-client issue in the
  SDK — clawdcursor is a server and never runs that client — and a librsvg
  CVE in sharp's bundled libvips); lockfile `npm audit fix` for `proxy-addr`.

- **Smaller npm package.** Source maps and type declarations no longer ship
  (no library entry point uses them): 893 kB → 622 kB packed. Removed dead
  files: `perf/` (patch notes for a deleted module), unused
  `src/core/classify` and `src/core/decompose`, two broken legacy test
  scripts, a stale `guides/README.md` and two old release drafts.

- **No more `punycode` deprecation warning on every command.** It came from a
  transitive dependency (nut-js → jimp → node-fetch@2 → whatwg-url@5 → tr46);
  only that one warning code (DEP0040) is silenced.
- **MCP servers no longer refuse to start when another is running.** The
  single-instance lock made every copy after the first exit with "already
  running … Kill it first". Claude Desktop runs several copies of one
  extension (protocol probe, main connection, Cowork/Code pool), and other
  editors may run clawdcursor at the same time, so the extension could never
  connect. The lock only existed to stop orphans piling up; each MCP server
  already exits on its own when its host goes away (stdin EOF + parent-PID
  watchdog). The `agent` daemon keeps its lock.

### Fixed

- **Windows clicks landed at a fraction of the target in DPI-aware hosts.** On
  a 225% display every click went to 1/2.25 of its target when the server ran
  inside Claude Desktop (an Electron utility process is DPI-aware, so nut-js
  already drives physical pixels). The mouse ratio was measured by a separate,
  DPI-unaware PowerShell and divided in anyway. It is now measured in-process;
  the PowerShell bridge keeps the logical ratio. This also removes a
  synchronous PowerShell call that stalled the MCP handshake on a cold start.

- **Screenshots and clicks work on any screen shape.** The screenshot scale
  came from the width alone, so portrait (1080×1920 → a 2 MP image), 4:3 and
  5:4 screens sent images over the model's limit; the provider shrank them
  again and every coordinate read back drifted (up to ~37% short). One helper
  (`llmSize`) now caps the long edge at 1280 px and the area at 1.15 MP for
  every capture path, the reported size, and the mouse mapping. Also:
  - scale factors are read live from the last capture instead of frozen at
    startup (rotation / resolution changes / a late first Wayland capture);
  - Linux X11 with two monitors no longer halves every click (the root window
    was compared to the primary output's width);
  - macOS: `agent` (daemon) mode maps to logical points like MCP mode (#154),
    and a "larger text" display (logical narrower than the image) scales down
    instead of clamping to 1;
  - Windows relative moves no longer overshoot by the DPI ratio;
  - OCR's conversion hint names the right factor.

- **Field fixes from a live session** driving Edge on Windows:
  - `type` text ending in a newline pastes the rest, then presses Return
    (single-line fields such as the address bar dropped a pasted `\n`).
  - `key ctrl+minus` (and other spelled-out keys) work on Windows.
  - `browser connect` never falls back to `chrome-extension://` pages, and
    says so when no regular web page is open instead of calling it the
    user's own session.
  - `triple_click` only adds select-all when the focused field is the one
    clicked.
  - `accessibility find` with a `processId` searches every window of the
    process, not just the first.
  - `computer zoom` is accepted as an alias of `screenshot_region`.

- **The CLI misread its arguments inside Electron hosts.** Claude Desktop runs
  extensions in an Electron utility process; commander's Electron detection
  took the script path for the command and the server died with
  `error: unknown command '…\cli.js'` before logging anything. The CLI now
  finds its own script in `argv` and parses what follows.

- **`expect` is checked before the action runs, on every path.** A malformed
  `expect` used to be rejected only AFTER the click/key had been sent, so a
  retrying agent acted twice. The projected MCP handlers, the agent loop and
  both batch executors now refuse with "expect rejected (nothing executed)"
  and touch nothing. `expect` and `verify`/`done` `assertions` also accept the
  JSON-encoded array string the compound schema already advertises for array
  params (all OSes).
- **`accessibility invoke` by name no longer misses an element `find` can see.**
  When the element is found but exposes no invoke/toggle/select pattern, the
  Windows and macOS bridges now surface its bounds and the by-name path falls
  back to clicking the bounds centre — only when the rect is sane and on the
  virtual screen (never INT_MIN, never offscreen) — reporting "via a11y bounds
  (coordinate fallback)". Windows `invokeElement` also normalizes
  `ControlType.Button` → `Button` like `findElements` does, instead of silently
  dropping the role filter.
- **Windows: unscoped `find` retries the window clawdcursor last focused.** An
  unscoped search follows the live foreground window; when that is the MCP
  host and the search is empty, it retries once against the window a prior
  `window focus` targeted, and "(no elements found)" now says which window(s)
  were searched.
- **Windows: a PowerShell bridge command timeout restarts the bridge.** The
  bridge protocol has no request ids; previously the next command was sent
  while the bridge was still busy and the late reply resolved the WRONG call.
- **macOS: `scripts/mac/find-element.jxa` is now UTF-8/LF** (it was committed
  as UTF-16LE with CRLF). A test now asserts every bridge script is UTF-8
  without a UTF-16 BOM and uses LF.
- **The compact surface could not drive a web page.** `window navigate`
  launched its own browser on the user debug port and never told the CDP
  driver, so the next `browser connect` attached to a *different* instance (the
  dedicated agent browser at `about:blank`), `page_context` saw an empty page,
  `type`/`select_option` failed, and `list_tabs` — which probed the user port
  directly — reported no browser at all. `navigate_browser` now goes through
  the one driver with the same attach-or-launch policy as `cdp_connect`
  (including `CLAWD_AGENT_CDP_OFF=1` attach-only), and `cdp_list_tabs` lists the
  connected browser's tabs. Attaching to a browser the user already has on the
  debug port keeps its tab discipline: the page opens in the agent's own tab
  and the result says so.
- **`browser` compound gains a `navigate` action** (`window navigate` still
  works). Every hint now names tools and actions that exist on the surface the
  caller is using: compact results say `browser {action:"connect"}` instead of
  `cdp_connect`, and projected agent-loop tools say `navigate_browser` /
  `cdp_page_context` instead of `browser_navigate` / `browser_read` (this also
  corrects `read_screen`'s hint to `ocr_read_screen`).
- **Screenshots had red and blue swapped on every OS that captures through
  nut-js (Windows, Linux X11, macOS fallback).** nut-js returns BGR pixels and
  every capture path handed them to the PNG encoder as RGB. A single shared
  helper now reorders the channels, so screenshots, region captures, monitor
  captures and the frames fed to OCR show true colours.

- **Linux X11 screenshots were black, which also blinded OCR.** The 4th byte
  of an X11 grab is 0, which the encoder read as "fully transparent". Screen
  captures are now always opaque.

- **The MCP server no longer crashes at startup on Wayland.** Without
  XWayland it segfaulted ("Could not open main display"); with XWayland
  (GNOME/KDE) it exited with an X11 BadMatch. Wayland sessions never touch
  the X11 screen APIs any more: screenshots and OCR use `grim` when it is
  installed (sway, Hyprland and other wlroots compositors) and otherwise
  return a clear "needs grim" error, and screen size comes from
  `swaymsg` / `wlr-randr` / `xrandr`.

- **Wayland input on Ubuntu 24.04 / Debian (ydotool 0.1.8).** clawdcursor
  spoke the ydotool 1.x syntax, which 0.1.8 either ignores while exiting 0
  (mouse moves "succeeded" without moving) or misreads (key presses typed
  digits, every click was a left click). The installed generation is now
  detected once and 0.1.8 gets its own syntax; what 0.1.8 cannot do at all
  (scroll, drag, holding keys) reports an honest error instead of typing
  stray characters. On ydotool 1.x, scrolling now uses the real wheel
  (`mousemove -w`) instead of a non-existent `scroll` command.
### Fixed (Linux)

Found driving the MCP server on Ubuntu 24.04 (Xvfb + openbox, GTK3/GTK4
apps, at-spi2, tesseract 5) and scored against the apps' own logs.

- **OCR failed on current distros.** tesseract 5 prints float confidences
  (`81.879456`); the Python parser used `int()` and the whole OCR call died
  with `ValueError`. Worse, the engine latched "OCR is not available" after
  that first failure, so every later call returned nothing in 1ms. The parser
  accepts floats, and the engine now only marks itself unavailable when the
  OCR binary / language pack is actually missing, not on a transient error.
- **`type` took 6 s and `clipboard_write` 3 s.** xclip / wl-copy fork a child
  that keeps serving the selection; with stdout/stderr piped it held the pipes
  open, so the adapter waited for a `close` that never came until the 3 s
  timeout (twice per `type`: paste + restore). The write now resolves on
  process exit and inherits no pipes. The forked server is never killed.
- **`window restore` left minimized windows minimized.** Clearing the
  `hidden` hint doesn't un-iconify an X window; the adapter now activates it
  (`wmctrl -i -a`) after clearing the states, the same path focus-by-title
  already took.
- **`list_windows` reported an empty process name for every window**, so
  `window focus processName:"gnome-calculator"` and `app_running` assertions
  never matched. Names come from `/proc/<pid>/cmdline` (argv[0] basename —
  not the 15-char-truncated `comm`), falling back to `comm`.
- **Unknown key names reported success.** `key combo:"notarealkey"` typed the
  word and answered "Pressed notarealkey"; `"super"` was typed as text. The
  Linux adapter now throws `Unknown key: "..."` like Windows and macOS, and
  bare modifiers (`super`, `ctrl`, `alt`, …) press the modifier key.
- **`GDK_SCALE` faked the DPI on X11.** With `GDK_SCALE=2` on a real
  1920×1080 X server, `list_displays` claimed dpiRatio 2 / 3840×2160 and every
  coordinate click landed at half the target. X11 input (xdotool, nut-js) is
  physical pixels — the env scale is only consulted on Wayland now, in both
  the platform adapter and the legacy desktop layer.
- **`accessibility find` without a process id searched the wrong app** (the
  bridge guessed by a focused-descendant heuristic, else took the first app on
  the bus); `wait_for` timed out for the same reason. Find / invoke now scope
  to the foreground window's pid by default, like Windows and macOS.
- **AT-SPI actions were a stub**, so `accessibility invoke / set_value /
  toggle / select / focus / get_value`, `smart_click`, `smart_type`,
  `find_button`→invoke and the `a11y_*` depth tools all failed on Linux even
  though `find` worked. `atspi-bridge.py --cmd invoke` drives the AT-SPI
  Action / EditableText / Value / Selection / Component interfaces and always
  returns the element's bounds so callers can fall back to a coordinate click;
  the legacy accessibility bridge routes its Linux branches to the adapter
  instead of answering "not implemented".
- **AT-SPI roles and bounds.** `compile_ui` showed role `unknown` for almost
  every element because raw AT-SPI role names (`push button`, `check box`,
  `combo box`, `text`, `menu item`, …) weren't mapped to the shared
  vocabulary, so `find_button` found no candidate. Roles are normalized
  (raw name kept as `subrole`, password fields flagged `secure`), a
  `controlType` filter now matches the normalized role, elements scrolled out
  of view (INT_MIN extents) are reported offscreen instead of at
  `-2147483648,-2147483648`, an empty or partial state set no longer marks a
  widget disabled (GTK4), and window-relative extents (GTK4 on X11 answers
  zeros for screen coordinates) are offset by the window origin when the
  bridge reports them. (libatspi's client cache stays on: disabling it made a
  single `find` on a real GTK3 app run past 30 s.)
- **OCR found no text on a Linux desktop.** Tesseract's default page mode is
  built for prose and read nothing from a 1080p screen of small UI labels.
  Linux OCR now runs sparse-text mode on a 2x-upscaled capture and maps the
  boxes back to screen pixels — every button label in the test app was read.

### Fixed (all platforms)

- **Hint rewriting corrupted JSON results.** Rewriting tool names in results
  to the caller's surface inserted raw double quotes into JSON, so every
  `system ocr` response failed to parse; it would also have edited tool names
  appearing in page text, files or the clipboard. JSON results and
  `<untrusted-screen-content>` blocks are now never rewritten.
- **`smart_click` could click the wrong item on a repeated OCR word.** Token
  coverage counted repeats, so "Row Row" matched "Row 50" and the wrong list
  row was clicked. Coverage now counts distinct target words.
- **The invoke-by-name coordinate fallback raises the target window first**
  when the lookup was scoped to a process, so the click can't land on a
  window covering the element.

## [1.5.11] - 2026-10-01 — honest compound surface; works with any model, host and OS (security)

Every bug here was hit driving clawdcursor for real to configure npm trusted
publishing during the v1.5.10 release — none are hypothetical.

### Security

- **macOS: unknown key and modifier names are refused.** `keyPress` builds an
  AppleScript program from the key combo, and a key name outside the known
  table (or an unknown modifier) was inserted without escaping. They now throw
  `Unknown key` / `Unknown modifier` before osascript runs, matching the Windows
  adapter, and the numbers interpolated into window scripts (process id,
  position, size) are coerced to integers. Valid combos emit exactly the same
  AppleScript as before.

- **The compound surface silently dropped arguments it advertised.**
  `buildCompoundSchema` unions every route delegate's parameters into one flat
  schema, so a parameter only ONE action implements is advertised on the WHOLE
  tool — and an action that never declared it ignored it in silence. No error,
  no warning, and the constraint the caller asked for was void. Same defect
  class as GHSA-35pc-g74h-p476, dangerous for the same reason: the publishing is
  what makes it bite, because the caller has positive evidence the control
  exists. `dispatchCompound` now surfaces ignored arguments and names which
  actions do accept them. A warning rather than an error, so a caller passing a
  surplus argument keeps working instead of failing mid-task.

- **`space` was dropped by every System A coordinate action.** `space: 'screen'`
  means "already physical, do not scale", but it was implemented only on
  click/drag/scroll. The other pointer tools advertised it and always
  image-scaled, so accessibility coordinates were scaled a SECOND time and the
  pointer landed on a different control than the agent had resolved. Now honored
  by `desktop_screenshot_region`, `mouse_click`, `mouse_double_click`,
  `mouse_right_click`, `mouse_hover`, `mouse_middle_click`, `mouse_triple_click`,
  `mouse_scroll_horizontal` and `mouse_drag_stepped`.

- **`setWindowState` fell through to the foreground window.** A selector that
  matched nothing fell through to `GetForegroundWindow()`, so closing a window
  that was not open posted `WM_CLOSE` to whatever happened to be in front — an
  unsaved document, or the agent's own host. Windows was the only adapter with
  this: Linux already failed closed and macOS fails closed through AppleScript.
  Omitting the selector still targets the foreground window, which is an
  explicit request; only a selector that resolved to nothing now fails.

- **`controlType` was dropped, then the search fuzzy-matched names.** The bridge
  keys its table on bare names, but everything the agent reads is normalized the
  other way and the schema's own example told callers to send the prefixed form
  — so the documented input was the one form that could not match, and the
  search ran unfiltered. Asking for a CheckBox named "Allow npm publish" could
  return a Text element named "npm". The same path backs invoke/toggle/select/
  set_value, so a dropped role filter could ACT on the wrong control. Both forms
  are now accepted, and an unhonorable type returns no results instead of
  degrading to a fuzzy name search.

- **Tool calls with malformed arguments were executed with empty ones.** When
  a provider sent arguments that were not valid JSON, they became `{}` and the
  tool ran anyway — a different action from the one requested. For
  `minimize_window`, which the safety gate does not stop, an empty selector
  targets the foreground window, so a garbled call minimized whatever was in
  front. Such calls are now refused and reported back to the model.

- **The dashboard served the control token off-loopback.** With remote binding
  enabled, the dashboard — which embeds the bearer token — was still served,
  so anyone who could reach the port and load `/` got full desktop control. It
  is now served on loopback only.

### Compatibility — any model, any host, any OS

- **The autonomous agent was blind on every non-Anthropic provider.** Anthropic
  lets a tool result carry images; the OpenAI wire format does not, and the
  translation dropped them. On OpenAI, Gemini, Mistral, xAI, Groq, Ollama and
  every OpenAI-compatible endpoint, a screenshot reached the model as the words
  "Screenshot captured", and the agent clicked at coordinates the model
  guessed. Images now travel in the message after the tool replies, which is
  where that format allows them.

- **Tool schemas now load on every model provider.** Hosts forward the
  server's schemas to whatever model the user picked, and three features on the
  wire are documented to make a provider reject the entire server: `anyOf` with
  a sibling description and a root `$schema` (Gemini), and `items: {}` with no
  type (OpenAI strict mode). All three are gone; inputs are validated exactly as
  before.

- **Modern OpenAI and OpenRouter keys were detected as Kimi** and failed with a
  401. Prefixed keys are now matched first. **OpenRouter is a supported
  provider** — one key, hundreds of models.

- **OCR clicks were converted twice on Windows/Linux HiDPI** (landing at ~1/5 of
  the target on a 2.25x display). They are now converted exactly once on every
  OS. The obvious fix would have broken every Retina Mac; the per-OS rule is now
  pinned by tests on all three platforms.

- **macOS:** switching browser tabs opened the OS app switcher (Cmd+Tab), and
  set-field's select-all prepended text instead of replacing it.

- **stdio hosts:** `console.debug`, `info`, `dir` and `table` still wrote to
  stdout, which is the protocol channel, and could corrupt it.

- **Install docs:** the one-click Cursor and VS Code badges did nothing on
  GitHub — it strips custom URL schemes — so they now use HTTPS redirects.
  The Zed snippet used an outdated format. Added verified configs for VS Code
  (which uses `servers`, not `mcpServers`), opencode, Gemini CLI and Cline, and a
  Windows `cmd /c` note for hosts that start servers without a shell.

- **Mixed-provider pipelines sent vision requests in the wrong format.** With
  a different provider for vision than for text (say, OpenAI text and Anthropic
  vision), vision calls used the main provider's wire format and key. They now
  use the vision layer's own.

- **OpenAI reasoning models (o1, o3, GPT-5) were sent parameters they reject**
  on the plain text and vision paths, which skipped the model-specific fixups
  every other path applied.

- **Streamed responses lost text** whenever a line was split across network
  reads, and failed outright when a stream arrived in small pieces.

### Added

- Regression coverage on the compact surface (`dispatchCompound`), which is
  exactly where the gap was — `max_cost` had been tested only on the agent-loop
  path, never through the compound. Includes an invariant test that every
  `computer` action taking x/y also declares `space`, so a new pointer tool
  cannot reintroduce the scaling bug.

### Known follow-ups

- `ps-bridge.ps1` has the same control-type drop in `Cmd-InvokeElement` for
  callers that bypass the adapter.
- `smart_click`/`smart_type` do not honor `expect`, so they can report hollow
  success on consequential actions.
- `accessibility.find` output carries no provenance, so a hit from the wrong
  application is invisible to the agent.

## [1.5.10] - 2026-09-27 — keyboard gate hardening (security)

> **First npm release since 1.5.7.** v1.5.8 and v1.5.9 were tagged and released
> on GitHub but never published to npm, so `npm i -g clawdcursor` and
> `npx -y clawdcursor` both still resolved to 1.5.7. Installing this version
> also delivers everything from those two releases — the HiDPI agent-path click
> fix, the self/host foreground guard, the retired-vision-model-id heal,
> deterministic MCP orphan reaping, `cursor_position`, and the
> GHSA-3v3f-5rwv-whc9 `batch allowConfirm` fix.

### Security

- **Close two independent bypasses of the SafetyLayer keyboard gate
  (GHSA-35pc-g74h-p476, medium).** `evaluate()` decided whether a combo was
  blocked only after matching the call against four tool *names*. The
  autonomous agent loop registers its keyboard tool as `key` and gates every
  call with `safetyEvaluate({ tool: call.name })`, so `key` matched none of
  them, is absent from `TOOL_TIER`, and fell through to the default allow:
  measured, 9 of 9 block- and confirm-tier combos resolved to `allow` on the
  agent path, `win+l` and `cmd+opt+esc` among them. Separately, `normalizeCombo`
  collapses whitespace, but a space-separated sequence is a documented input, so
  `esc win+l` became `escwin+l`, matched no entry, and the executor then split
  that same string and pressed `win+l`. Neither backstop caught the result: both
  carried their own three-entry copy (`alt+f4`, `ctrl+alt+delete`,
  `ctrl+alt+del`) that omits every machine-locking combo, so on the agent-loop
  path a lock or force-quit passed both layers and reached the OS.

  Keyboard calls are now detected by argument shape rather than tool name, which
  also survives the next rename; matching is sequence-aware and reports which
  element offended; and both backstops defer to `keys-blocklist` at hard tier
  only, so confirm-tier combos keep their `allowConfirm` path. Reachable by an
  operator running `clawdcursor agent` against a task built from untrusted
  content. All versions through 1.5.9 are affected. Reported by @kasparovabi.

- **Clear every HIGH dependency advisory.** Four production advisories were
  shipping, the most serious being `fast-uri` (SSRF and host confusion, six
  advisories) reached through the MCP SDK's `ajv`; also `express-rate-limit`,
  `ip-address`, and `sharp`. None were real version constraints — all were stale
  lockfile resolutions the declared ranges already permitted. Both `overrides`
  pins were removed rather than bumped, because each had rotted into the thing
  it was added to prevent: `ip-address: 10.1.1` sits inside its own `<=10.3.0`
  advisory range and was forcing a vulnerable version over
  `express-rate-limit`'s safe `^10.2.0`. HIGH/CRITICAL count is now zero in both
  production and dev.

### Fixed

- **CI is unstuck.** `cross-platform.yml` gates on
  `npm audit --audit-level=high --omit=dev`. With four HIGH production
  advisories outstanding, no single dependency PR could clear them all, so every
  one of the 16 open dependency PRs failed all six jobs and none could merge —
  a deadlock rather than 16 independent failures.

### Added

- Regression coverage for the keyboard gate under the tool name the agent loop
  actually uses. `safety-layer.test.ts` only ever passed `key_press`, which is
  why neither bypass was caught; the new cases pin `key`, the arg-shape path for
  a renamed tool, sequence handling, strongest-tier selection, and
  no-over-block controls.

## [1.5.9] - 2026-07-03 — batch confirm-tier hardening (security)

### Security

- **Close the `batch` `allowConfirm` bypass (GHSA-3v3f-5rwv-whc9, high).** The
  `batch` MCP tool accepted a caller-controlled `allowConfirm:true` that skipped
  the confirm-tier `SafetyLayer` halt, letting any bearer-token holder or a
  compromised agent run confirm-gated actions (e.g. `open_uri file:` launching an
  arbitrary OS handler) that a direct `tools/call` would stop. `allowConfirm` is
  now honored only when the operator started the daemon with
  `CLAWD_BATCH_ALLOW_CONFIRM=1`; a caller-supplied flag alone can no longer
  satisfy a confirm step. Block-tier remains unbypassable, and the agent-loop
  batch was never affected (it already halts on any non-allow verdict). v1.5.8
  and earlier are affected; there is no npm release of 1.5.8 (it went straight
  to 1.5.9).

### Changed

- **clawdcursor.com**: removed every em/en dash from the copy and tightened the
  page a further ~16% on top of the v1.5.8 cut.

## [1.5.8] - 2026-07-02 — the agent path clicks straight

The autonomous agent path (`clawdcursor agent` + granular `click`/`smart_click`)
now behaves on HiDPI displays, WebView2 apps expose their real accessibility
tree, and a set of first-run failures that read like credential problems are
fixed at the root.

### Fixed

- **HiDPI clicks on the agent path land on target.** `WindowsAdapter` mouse
  functions now convert physical→logical (`÷dpiRatio`) exactly like
  `NativeDesktop` has since v1.5.6 — the autonomous agent was still clicking
  ~2.25× off on scaled displays and force-foregrounding the wrong window. The
  conversion feeds both the cursor move and the `activate-at-point` foreground
  check so they can never disagree. (#173)
- **The controller can no longer steal the stage.** The foreground bridge
  refuses to raise AI-host windows (Claude, Cursor, Code, Windsurf — extend via
  `CLAWD_FOREGROUND_DENYLIST`) or clawdcursor's own consoles at a click point,
  and reports `TARGET OCCLUDED` guidance instead. The pre-click focus guard
  gained an `activeApp` fallback for anchor-less delegated tasks, with the same
  denylist on the fallback so it can't raise the host on macOS/Linux either. (#173)
- **WebView2/Electron apps (new Outlook, Teams, VS Code…) expose their real
  a11y tree.** Unnamed wrapper Panes/Groups no longer consume tree-walk depth
  or bloat the snapshot — measured on new Outlook: 7 named elements before →
  113 after at the same depth budget, including To/Subject/Message body/Send.
  Form tasks that escalated to OCR + vision now run on the cheap a11y path. (#173)
- **Retired Anthropic vision model id healed everywhere.** The dead
  `claude-sonnet-4-20250514` default 404'd mid-task the moment vision was
  needed (it read like a billing failure). Fixed in the provider defaults AND
  auto-healed when read from persisted configs, which override code defaults
  and would otherwise keep every existing install broken after upgrade. (#173)
- **No more orphaned processes.** `doctor` auto-exits after 5 idle minutes on
  both of its prompt surfaces instead of hanging forever with its PowerShell
  bridge child; stale MCP locks from quit/reopen editor hosts are reaped
  deterministically via a parent-PID watchdog. (#173, #175)
- **Banner/bridge spawns can't flash-steal foreground** (`windowsHide` on the
  pill/glow/ps-bridge PowerShell spawns). (#173)

### Added

- **`cursor_position` tool** (granular + compact `computer` group) — Anthropic
  computer-use parity pointer read; round-trips exactly with `mouse_hover` on
  every OS. (#176)

### Changed

- **Onboarding fixes for first-time agents**: README's HTTP example sends the
  required MCP `Accept` header (it 406'd before), the consent error offers the
  `npx` variant for plugin users with no global install, `llms.txt` no longer
  documents a nonexistent `--granular` flag, tool counts are normalized to the
  real 98 granular / 7 compound everywhere, and Zed gets a correct
  `context_servers` config block. (#176)
- **clawdcursor.com**: mobile layout fixed (clipped tools table, overlapping
  copy button, stats grid, cursor animation on touch) and visible copy cut
  ~40%; Quick Start now sits directly under the hero. (#176)

## [1.5.7] - 2026-06-26 — accuracy + repo polish

Documentation-and-hygiene release; no runtime behavior change.

### Changed

- **Reframed the perception story around the UI State Compiler.** README, website
  (`docs/index.html` + `llms.txt`), and `SKILL.md` now say what clawdcursor
  actually does: it **compiles the screen into one fused UI map** (accessibility
  tree + OCR, elements with stable `el_NN` ids) and acts on elements **by id** —
  dropping to the **screenshot/vision tier** (live pixel coords off the current
  frame) only as a last resort, for canvas-only or custom-drawn UIs. Replaces the
  old "reads the a11y tree, screenshots as fallback" framing.
- **Fixed a cost-tier inaccuracy in `SKILL.md`:** "screenshot" and "vision" were
  listed as two tiers (they're one — the only tier that puts pixels in the model),
  and `smart_read`/`smart_click`/`smart_type` were mis-filed under vision when
  they're OCR-backed. Now a correct 3-tier ladder (structured → OCR → screenshot).

### Repo hygiene

- ESLint is now **0 warnings** (was 16): removed dead imports + stale
  `eslint-disable` directives, fixed useless escapes, and documented the
  intentional control-char sanitisers at source.
- Added `CODE_OF_CONDUCT.md` (Contributor Covenant v2.1), `.editorconfig`, and
  `.gitattributes` (`eol=lf` — line-ending hygiene for a cross-OS project).
- CI (`cross-platform.yml`): added a `concurrency` group (cancel in-progress PR
  runs) and a 30-minute job timeout; dropped the dead `master` push trigger.

## [1.5.6] - 2026-06-25 — straight-line cross-OS onboarding + HiDPI clicks

The theme is **an agent can install clawdcursor and actually take control** — the
two things that were blocking that, plus a frictionless install path.

### Fixed

- **HiDPI clicks land on target (Windows/Linux-X11).** On a scaled display every
  coordinate click/drag landed ~`dpiRatio`× off and stole foreground to the wrong
  window. `NativeDesktop` mouse ops now convert physical→logical (`÷dpiRatio`), so
  clicks hit where intended. macOS is explicitly exempt (callers already pass
  logical there — avoids re-introducing the #154 Retina double-convert). (#170)
- **No more opaque "MCP server failed."** A missing one-time consent used to
  `process.exit(1)` the `mcp` server, and the reason went only to stderr (which
  editor hosts hide). Consent is now non-fatal and **visible**: every tool call
  returns a clear `clawdcursor consent --accept` prompt until consent is given,
  re-checked per call (takes effect with no restart). (#169)

### Added

- **One-paste install into any MCP host.** A Claude Code plugin marketplace
  (`.claude-plugin/marketplace.json`), `server.json` registry launch args
  (`mcp --compact` via npx), and per-host README snippets — install the way every
  other MCP server is distributed. The plugin's skill is single-sourced from the
  root `SKILL.md` (auto-copied + drift-guarded). (#168)

### Security / maintenance

- **hono → 4.12.26** — fixes a HIGH `serve-static` path-traversal advisory on
  Windows (`%5C`). (#167)
- Dependency bumps: `@types/node` 26, `eslint` 10.5 + `@typescript-eslint` 8.62,
  `@vitest/coverage-v8` 4.1.9, `sharp` 0.35, `playwright` 1.61, `form-data` 4.0.6.

## [1.5.5] - 2026-06-16 — the skill follows the install (cross-framework)

### Fixed

- **MCP-direct installs got the tools but not the skill.** The cross-framework
  skill registration (Claude Code, OpenClaw, Codex, Cursor) lived *only* inside
  `clawdcursor doctor` — which the MCP-first onboarding explicitly tells people to
  skip. So an agent connected over MCP saw bare tools with none of the "how to use
  me" knowledge (fallback positioning, the el_NN UI map, sustainable/autonomous
  execution via the daemon + `task`), and clawdcursor stopped appearing as a skill.
  Registration is now extracted into a shared module and runs on **`consent`** (the
  always-required step) and via a new **`clawdcursor register-skill`** command, so
  the skill installs into every detected agent framework regardless of install path.

### Changed

- **Richer MCP server `instructions`.** Even an agent with no skill file (a host
  that doesn't support skills) now learns the essentials on connect: drive UI
  symbolically (`compile_ui` / `find_button` / `find_field` → `{element_id,
  snapshot_id}`, survives layout shifts), verify with `expect`, the fallback-only
  positioning, and where to find the full guide (the registered skill or
  `clawdcursor.com/llms.txt`).

## [1.5.4] - 2026-06-15 — install & distribution hardening

### Changed

- **Installer is now `npm i -g`, not a git-clone-and-build.** The
  `curl … | bash` / `irm … | iex` one-liners previously cloned the repo and ran
  `npm install` + `npm run build` on the user's machine — requiring git and a
  full build toolchain, and diverging from the `npm i -g clawdcursor` the README
  advertises. They now install the published package globally. macOS still gets
  a working native helper because the package's `postinstall` builds and
  ad-hoc-signs it (ad-hoc is `build.sh`'s default). `VERSION=vX.Y.Z` still pins,
  now via `clawdcursor@X.Y.Z`.
- **New Claude Code plugin** (`.claude-plugin/plugin.json`) registers the MCP
  server in compact mode — launched via `npx -y clawdcursor` so there's **no
  global install to do first** (npx fetches on demand, or uses a global install
  if present), while still resolving the package `bin` so it survives entry-path
  refactors — and bundles the root `SKILL.md`. A one-step, config-free install
  for Claude Code. Manifest version auto-syncs via `scripts/sync-version.ts`
  (and is guarded by the version-drift test).

### Fixed

- **Back-compat entry point at `dist/index.js`.** v0.x shipped the CLI there;
  v1.0 moved it to `dist/surface/cli.js`. Hosts that had hard-pinned
  `node <pkg>/dist/index.js …` (e.g. a hand-written MCP entry in Claude Code's
  `.claude.json`) silently broke on a routine `npm i -g clawdcursor` upgrade —
  the MCP server just failed to start with no clear cause. A thin re-export
  shim (`src/index.ts` → `dist/index.js`) now forwards to the real CLI, so those
  pinned paths keep working across the move. New configs should still launch the
  `clawdcursor` bin directly or use the Claude Code plugin, neither of which
  pins a deep dist path.
- **`uninstall` no longer dead-ends.** It removes the global `clawdcursor`
  command, so `clawdcursor install` can't follow it — and the old success
  message only said how to delete *more*. Uninstall now prints the reinstall
  one-liner (`npm i -g clawdcursor`, plus the OS turnkey installer), so there's
  always an obvious way back.

## [1.5.3] - 2026-06-14 — edge-glow indicator + security hardening

### Added

- **Screen-edge "task in progress" glow.** A full-screen, click-through amber
  glow pulses (dim ↔ bright) on all four screen edges whenever an agent is
  driving the desktop — ambient, at-a-glance awareness that automation is live.
  It rides the same lifecycle as the control-banner pill (shown together,
  hidden together) and never steals focus or intercepts input: a per-pixel-alpha
  layered window with `WS_EX_NOACTIVATE | WS_EX_TRANSPARENT`. Opt out of just the
  glow with `CLAWD_NO_GLOW=1` — the pill (and its double-click-to-stop) stays.
  Windows-only today, like the banner; the API is platform-neutral so
  macOS/Linux overlays can land later. (`scripts/edge-glow.ps1`)

### Security / hardening

- **Insecure temp files (CWE-377).** The `agent console` terminal scripts were
  written to a predictable `tmpdir/clawdcursor-task-<time>.{ps1,sh}` path and
  then executed; they now use a private `fs.mkdtemp()` directory. The macOS
  screenshot temp moved from `Date.now()` to `crypto.randomUUID()`. A
  source-invariant guard test keeps predictable temp-file names from returning.
- **Browser user-data dir** used a `/tmp` fallback that is wrong on Windows —
  now `os.tmpdir()`. The unreachable pre-adapter launch fallback gained a
  metacharacter guard so a crafted app name can't escape the PowerShell command.
- **Code-scanning sweep.** Closed the real CodeQL alerts and documented the
  false positives (the snapshot fingerprint SHA-1 is a non-credential checksum;
  an assertion `fs.open` is read-only). The transitive `file-type` advisory was
  assessed unreachable (the vulnerable ASF path never runs) and dismissed.

## [1.5.2] - 2026-06-13 — reliability, honest verification, transparency

The theme of this patch is **trust**: the cheap perception path works for
external agents again, a task can no longer claim success it can't back, and a
human at the machine always sees (and can stop) automation. Every fix came
from driving real apps live; all are regression-tested.

### Fixed — perception over MCP (the big ones)

- **`read_screen` returned an empty tree for *every* app over MCP.** It didn't
  default to the active window's pid, so the accessibility bridge built no
  tree. It now resolves the foreground pid (parity with `find_element`) on
  Windows, macOS, and Linux — the flagship cheap-perception path works again.
- **Every "element not found" stalled ~20 seconds.** The PowerShell bridge
  emitted nothing for an empty result (the array unrolled to zero objects), so
  the call timed out; a single match also unwrapped to a bare object and was
  dropped. Both fixed — a miss now returns in well under a second.
- **`open_app` launched apps in the background**, so the next focused-window
  action targeted the wrong window. It now brings the launched window to the
  foreground.

### Fixed — honest results (no false success)

- **Verification integrity.** A task that changed the screen can no longer be
  marked `done` on evidence that was already true before it acted (an ambient
  clock, an already-open window). New `file_changed_since_start` assertion
  proves a file was actually written during the task.
- **`open_file` on a folder** no longer reports a bare "Opened" when Explorer
  actually landed on Home — it verifies the folder window opened (and no
  longer falls back to a Start-Menu search that types into the search box).
- **`open_uri` now opens `ms-settings:` and similar** COM-handler schemes via a
  ShellExecute fallback (they have no launchable executable), instead of
  failing with "no registered handler".

### Changed — safety calibration

- **Key blocklist is now two-tier.** Genuinely dangerous combos
  (Ctrl+Alt+Del, Win+L, force-quit, shutdown) stay hard-blocked; consequential
  but legitimate ones (Win+D show-desktop, Ctrl+W close-tab, Alt+F4, Win+R…)
  are now **confirm-tier** — usable with approval instead of dead-ended behind
  a message that falsely promised a confirm path.
- **`minimize_window` no longer asks for confirmation** (tier 1, not 2) — it's
  reversible, and the granular tool now matches the compound `window`
  `{minimize}` surface that already allowed it.

### Added — on-screen control banner (transparency)

- **"ClawdCursor — desktop control in progress" banner**: a topmost,
  no-focus-steal pill at the top-center of the screen with a blinking red
  recording dot, shown whenever an agent is actively driving the desktop —
  pinned for the whole run of an autonomous task, and activity-triggered
  (auto-hides after ~30s idle) for external agents driving over MCP
  (stdio or HTTP). **Double-click it to stop**: runs the `clawdcursor stop`
  flow (abort in-flight task → graceful shutdown). The human at the machine
  always knows, and always has a kill switch. Windows today (macOS/Linux
  adapters welcome — the controller is platform-neutral); disable with
  `--no-banner` or `CLAWD_NO_BANNER=1`.

- Unmatched HTTP routes now return a JSON 404 with the endpoint list instead of
  Express's default HTML error page.

## [1.5.1] - 2026-06-12 — bulletproofing patch (live-session bugs)

Every fix in this patch came from a real failure observed while agents drove
real UIs — found in live runs, fixed at the root, regression-tested.

### Fixed — safety

- **Coordinate clicks can no longer silently land on the wrong window.** When
  Windows' foreground-lock defeats the pre-click activation (or the click
  point is over a different window), `click`/`smart_click` now return a loud
  **"⚠ FOCUS NOT CONFIRMED — DO NOT type next"** warning with the window that
  was actually promoted, instead of a hollow success. The trigger was a real
  keystroke leak: an OTP typed after a missed click went into a background
  chat window.

### Fixed — `task` delegation no longer times out MCP clients

- `task` / `delegate_to_agent` used to await the **whole** autonomous loop, so
  any task longer than the client's per-call timeout (~60s) "timed out" while
  the work finished invisibly. Now it waits up to `timeout` seconds (default
  45, clamped 1–50): finished → result as before; still running → a
  `{status:"running"}` receipt with live progress while the loop continues.
  Re-calling with the **same** task text re-attaches (never restarts); the
  compact `task` tool gains `{action:"status"}` / `{action:"abort"}`.
  A client-side timeout is **not** a task failure.

### Fixed — perception honesty

- Window/element guards (`expect:{window:...}`) now normalize invisible
  Unicode — Edge's title contains a no-break space in "Microsoft Edge" that
  made correct guards fail.
- The a11y → CDP DOM fallback verifies the connected page actually corresponds
  to the **focused** window before answering; it no longer reports another
  browser's buttons as if they were on the focused page.

### Fixed — ergonomics

- The agent's dedicated browser launches maximized (fresh profiles used to
  open as a tiny window).
- `consent` / README / website / `doctor --help` now state the two-path
  onboarding truth: MCP setup is `consent` + (macOS) `grant` — `doctor` is
  only for the autonomous `agent` mode. macOS: Accessibility is required;
  Screen Recording is optional (vision fallback only).

## [1.5.0] - 2026-06-11 — UI State Compiler + reactive verification

The headline of this release is a new perception substrate and a verification
discipline that together let a cheap text model drive the desktop reliably,
without reaching for screenshots. No tools were renamed — existing editor
permission allowlists keep working; v1.5.0 only **adds** capability.

### Added — the el_NN UI State Compiler

- **`compile_ui`** fuses the accessibility tree and OCR into ONE confidence-scored,
  source-attributed UI map: every element gets a stable `el_NN` id, a role, a
  name, coordinates, and capability flags. Act on an element symbolically via
  `{element_id, snapshot_id}` — near-free in tokens, DPI-proof, and it survives
  layout shifts.
- **Semantic finders** `find_action_button(intent)` / `find_input_field(purpose)`
  locate a target by meaning (synonyms + geometric label association) and return
  the `el_NN` to act on, escalating to OCR only when the a11y tree is sparse.
- These are reachable from BOTH the granular surface and the compact
  `accessibility` compound (`action: "compile_ui" | "find_button" | "find_field"`).

### Added — reactive step discipline (Layer C)

- Consequential actions (`invoke_element`, `set_field_value`, `type`, `key`,
  `click`, `drag`, …) take an optional **`expect`** array of assertions. After the
  action, clawdcursor verifies the stated outcome — polling for a short settle
  window so asynchronous UIs (chip resolution, lazy title updates) aren't falsely
  failed — and reports a **DEVIATION** when the UI didn't obey, instead of
  reporting a hollow success. The agent adapts rather than building on a false
  assumption.
- A new `move` (hover) action and a stepped `drag` `path` (curve tracing) round
  out the canvas/gesture surface.

### Fixed — agent-loop reliability (internal audit)

- The post-action UI map is no longer invalidated the instant it's advertised —
  `el_NN` refs offered for the next turn now actually resolve.
- Ref freshness no longer races the LLM round-trip (TTL widened; event-driven
  invalidation + the window guard are the real staleness signals).
- `batch` steps now get the FULL single-call pipeline: label resolution for the
  safety gate, active-app refresh between steps, outcome-gated map invalidation,
  and per-step `expect` verification.
- Coordinate-space default follows context (image-space only while a screenshot
  is actually in context; it no longer latches on for the rest of a run).
- Every screen-derived tool output (a11y, OCR, page DOM, clipboard) is wrapped in
  `<untrusted-screen-content>` delimiters — prompt-injection defense now covers
  every perception path, not just two.

### Fixed — external-agent (MCP) surface

- The `el_NN` substrate is now reachable over stdio MCP (a session UIMap holder
  is constructed for the editor-hosted server, not only the daemon).
- The safety gate resolves `el_NN` refs to their element label over MCP too, so
  destructive-label gating (Send/Delete/Pay) fires the same as in-loop; a
  caller-supplied `expect` is honored on the MCP route.
- `cdp_connect` / `browser_connect` now disclose when they **attached to your
  existing browser session** vs launched a dedicated agent-owned instance.
- `get_value` reads the editor's text via TextPattern (Windows) / non-empty
  AXValue (macOS) when ValuePattern is empty — fixes false "value is blank"
  reads on Win11 Notepad and the duplicate-write retries they caused.
- `read_clipboard` output is untrusted-wrapped; `close_window` warns it discards
  all tabs/documents; dead `system` compound actions removed; `shortcuts_list`
  drops platform-empty keys and de-duplicates.

### Changed — security & browser ownership (post-RC hardening, same release)

- **Loopback-only bind is now enforced.** The daemon refuses to start when
  `server.host` is a non-loopback address unless launched with
  `--allow-remote` (which prints a loud warning). If you deliberately bind to
  `0.0.0.0`/a LAN IP, add the flag; otherwise set the host back to `127.0.0.1`.
- **The agent's dedicated browser moved to its own CDP port** (`9333`, env
  `CLAWD_AGENT_CDP_PORT`); port `9223` is now reserved for browsers *you* put
  on the wire (`relaunch_with_cdp`, your own debug flags). Ownership is encoded
  in the port, the dedicated instance's window is labeled
  *"ClawdCursor — agent browser"*, and in attached mode navigation mechanically
  opens the agent's **own tab** — your tabs are never navigated away.
- `mouse_triple_click` follows up with select-all when it lands in an edit
  field, so typing after it replaces pre-filled text (Save As dialogs).
- Dependencies: commander 15, zod 4 (the MCP SDK peer-supports both), tsx
  4.22.4.
- CI: coverage ratchet thresholds + a production-path perf tripwire join the
  existing npm-audit gate; the MCP SDK boundary is now explicitly typed.

### Fixed — macOS parity (cross-platform audit)

- **el_NN now works on macOS.** The role map was Windows-UIA-only, so macOS AX
  text fields and links resolved to "unknown" and the find/fill/link-click path
  was effectively dead — added the AX role synonyms.
- **macOS password fields are redacted.** Secureness lives in the AX *subrole*
  (`AXSecureTextField`); the helper now reads it and withholds the value, so a
  secret never reaches the prompt or the fingerprint.
- The no-coordinate `scroll` center is computed in the driver's coordinate space
  (logical points on Retina) instead of mislanding 2× off.
- macOS UI-tree traversal deepened to match Windows (depth 8), so `compile_ui`
  sees real apps instead of a near-empty tree.
- README corrected: `clawdcursor grant` approves permissions; it does not build
  the native helper.

## [1.0.4] - 2026-06-07 — fix Windows minimize/resize (#153)

- **`window minimize` (and `window resize`) silently did nothing on Windows.**
  Root cause: the PowerShell those commands run is built as a single concatenated
  line and executed via `powershell.exe -Command <string>`, but it opened the
  `Add-Type -MemberDefinition` block with a **here-string** (`@"…"@`). A here-string
  header must be the last token on its line — on a single line PowerShell raises
  *"No characters are allowed after a here-string header before the end of the line"*
  and the **entire script fails to parse**, so the call produced no output and
  returned `false`. Reported for UWP apps (Calculator/Settings) but it affected
  every window. Switched to a single-quoted `-MemberDefinition '…'` (C# double-quotes
  are literal inside it). Fixed in `setWindowState` (minimize/maximize/restore/close)
  and `setWindowBounds` (resize); a static guard test prevents the here-string from
  returning.
- Minimize now also drives the transition through the UIA `WindowPattern`
  (`SetWindowVisualState`) with a title-first window lookup, the supported
  cross-process path for UWP / ApplicationFrameHost-hosted windows whose Win32
  `ShowWindow(SW_MINIMIZE)` no-ops; falls back to `ShowWindowAsync` for plain Win32.
  Verified live on Calculator: minimize / restore / maximize / restore all succeed.

## [1.0.3] - 2026-06-07 — fix macOS install/update loop (#155)

- **macOS updates were blocked after the first install.** `native/build.sh` writes
  the helper into the git tree (`native/ClawdCursor.app/`, `native/.build/`), but
  those weren't gitignored — so `install.sh`'s clean-tree guard saw a "dirty" tree
  and refused every subsequent update. Now gitignored, and the generated
  `native/ClawdCursor.app/Contents/Info.plist` (which made git descend into the
  `.app` and surface the untracked binaries) is untracked — `build.sh` regenerates
  it. The `.app` is built on-device and was never in the npm package.
- `clawdcursor uninstall` now also removes the native build artifacts.

## [1.0.2] - 2026-06-07 — resilient uninstall

- **`clawdcursor uninstall` no longer crashes on Windows when a file is locked.**
  A still-held handle on `~/.clawdcursor` (a running daemon, or the process's own
  log file) raised `EPERM`, which escaped as an `unhandledRejection` and aborted
  the uninstall half-done (config removed, global link + data dir left behind).
  Each removal step now retries transient locks (`rmSync` maxRetries) and, on a
  hard failure, warns + continues + lists the leftovers to delete manually —
  instead of crashing the whole command.

## [1.0.1] - 2026-06-06 — first npm publish + code-scanning cleanup

- First v1.x release published to the npm registry (`npm i -g clawdcursor`).
- Cleaned 4 CodeQL `js/unused-local-variable` notes (dead `shotToBlock` helper in
  agent.ts, unused `beforeEach`/`invokeTool` in the characterization test, unused
  `STEPS` const in scripts/measure-batch-tokens.ts). No behavior change.

## [1.0.0] - 2026-06-06 — toolbox-first: pipeline removed, tools unified, thin agent loop

> **Breaking (major).** clawdcursor is now a desktop MCP **toolbox** for any agent, plus a thin *optional* autonomous loop. The autonomous morph pipeline (router → blind/hybrid/vision, decompose, verify, reflector) is gone — a capable model is its own pipeline. The `task` tool still hands a whole task to a cheaper configured model that "takes the wheel"; 4 pipeline-introspection tools were removed (catalog 98 → 94).

### macOS

- **#154 (HiDPI/Retina mouse):** clicks/drags/moves no longer land ~2× off-target — mouse coords now map image-space → **logical** points on macOS (nut-js drives in logical points), physical on Windows/Linux. *(Correct by construction; needs real-Mac verification.)*
- **#150 / #151:** native helper bundle is signable (Info.plist generated, comment-free entitlements) and the mac/linux runtime scripts ship in the package. *(Confirmed on a real Mac, macOS 26.)*
- **#149:** screenshot helper inherits the daemon's Screen-Recording grant — ad-hoc signing no longer uses hardened runtime. *(Pending real-Mac re-verification.)*
- `window focus` by `processId` / `processName` now works on macOS (the JXA flag names were wrong).

### Perception — cheap-first guidance made explicit

The MCP connect-time instructions and tool descriptions now spell out the escalation: read the accessibility tree first → OCR when the tree is empty/sparse → screenshot only as a last resort; prefer named-target actions over pixel coordinates. Every tool also carries a `[act] < [inspect] < [perceive-text] < [perceive-image]` cost-class prefix.

### Removed — autonomous pipeline cluster (~13,000 LOC)

The router → blind/hybrid/vision morph ladder, preprocessor, decomposer, classifier,
verifier (ground-truth signals), Reflector, and knowledge/guide loader have all been
deleted. The file surface removed:

- `src/core/pipeline.ts`, `src/core/verifier.ts`, `src/core/compound.ts`,
  `src/core/palettes.ts`, `src/core/handoff.ts`, `src/core/desktop-survey.ts`
- `src/core/classify/` (full directory)
- `src/core/decompose/` (full directory)
- `src/core/skills/` (full directory)
- `src/core/router/` (full directory)
- `src/core/knowledge/` (full directory)

Four granular tools removed alongside the pipeline:
`classify_task`, `detect_app`, `get_app_guide`, `learn_app`.

The `clawdcursor guides` CLI command is removed.

### Changed — thin agent loop replaces the morph ladder

`agent.ts` is rewired to a single `runAgent` loop: the configured model perceives the
desktop (a11y → OCR → screenshot as needed), selects tools, and iterates until done or
the turn budget is exhausted. No rung selection, no mode flags, no rung escalation.
`AgentInput` is simplified: `task / maxTurns / isAborted / targetWindow` only.

`buildUnifiedTools()` and `buildSystemPrompt()` no longer accept a mode or capability
argument — they return the full unified toolbox.

### Changed — MCP tool count

Granular catalog drops from 98 to **94 tools** (the four pipeline-only tools removed).
Compact surface: `computer` · `accessibility` · `window` · `system` · `browser` · `task` · `batch` = **7 entries**.

### Changed — `task` delegation

`submit_task` → `agent.executeTask` → `_executeTask` → `runAgent`. The thin loop is the
configured model self-driving the toolbox. Framing: an expensive external agent can
delegate grunt work to clawdcursor's cheaper configured model, which takes the wheel.

### Added — `batch` tool

New `batch` tool collapses N tool calls into one round-trip (declarative, guarded,
safety-gated per step). Each step is `{ name, arguments, expect? }`; optional `expect`
re-perceives before the step and halts on mismatch. On any guard miss, safety stop, or
error the batch halts and returns a per-step trace. `dryRun:true` pre-scans safety tiers
without executing. The efficiency lever for a driving agent: N calls → 1.

---

### Tool-unification migration (also part of 1.0.0)

### Changed — one tool implementation, used everywhere

The MCP tool surface and the internal autonomous agent-loop used to carry **two
parallel implementations** of ~35 of the same tools (~2,100 LOC of duplication).
The MCP surface now **projects from the agent-loop (System B) implementations** via
`projectToToolDefinition`, so external agents inherit the reliability tweaks that
were previously internal-only: smushed-coordinate coercion, focus-theft
detection/reporting, automatic pid-scoping for a11y searches, the clipboard
paste fast-path, and conditional coordinate scaling.

- ~34 tools migrated (window, keyboard, mouse, a11y/perception, CDP). **Tool names
  are unchanged — no renames** (the MCP catalog stays at 98 tools), so existing
  editor/agent permission allowlists keep working. Parameters are backward-compatible
  with one exception: `mouse_drag` drops the `x1/y1/x2/y2` convenience aliases (use the
  canonical `startX/startY/endX/endY`, which are unchanged).
- Tools where System A is richer or unique are **kept on System A**: `ocr_read_screen`
  (structured `elements[]`+bounds output), `smart_*`, `find_element`,
  `navigate_browser` (the browser *launcher*), `cdp_evaluate/select/wait/tabs/scroll`,
  and the extra mouse variants.
- A shared characterization test-suite pins the System B behaviors so the projection
  can't silently regress them.
- (Pending) deletion of the now-dead System A handler bodies — the LOC drop lands
  in a follow-up; this release makes System B the single source of truth.

### Fixed

- **Packaging (#151):** the published package now ships the macOS (`scripts/mac/`)
  and Linux (`scripts/linux/`) runtime scripts. Previously only Windows `.ps1` files
  were whitelisted, so accessibility/window/OCR tools were dead on mac/Linux installs
  — the same class of bug as the earlier Windows-bridge omission.
- **macOS native helper (#150):** `native/build.sh` now generates `Contents/Info.plist`
  (without it the `.app` is an invalid, unsignable bundle) and `entitlements.plist` no
  longer contains XML comments that `codesign`'s AMFI parser rejects. Unblocks the
  signed-bundle path that TCC (Accessibility / Screen Recording) and #149 depend on.
  (Final macOS sign/run verification is tracked in #150 / #149.)
- **Compact-surface friction:** native-name aliases stop the MCP validator from
  silently dropping a correctly-intended arg; a central required-arg guard converts the
  crash-on-undefined class into actionable errors; `open_app`/`open_file`/`open_url` are
  reachable from the `system` compound (not just `window`); an unknown action now names
  the compound that owns it; `key_press` accepts space-separated key sequences.
- **a11y consistency:** `smart_click` / `smart_type` / `smart_read` accept `name` as an
  alias for `target` (the rest of the accessibility surface uses `name`).
- Confirm-tier safety and `task`-unavailable error messages are now actionable.

### Behavior changes (v2)

### Migration notes (v2 behavior change)

**`mouse_click` / `mouse_drag` / `mouse_scroll` — `space:'screen'` no longer double-scales**

External MCP callers that omit the `space` parameter are **unaffected** — omitting `space` continues to default to `'image'`, which applies the same image→physical scaling that all previous releases applied.

The one behavior change is for callers that explicitly pass `space:'screen'`:

| Caller behavior | v1.x result | v2 result |
|---|---|---|
| `{x, y}` (no `space`) | scaled (image→physical) | scaled (image→physical) — **unchanged** |
| `{x, y, space:'image'}` | scaled (image→physical) | scaled (image→physical) — **unchanged** |
| `{x, y, space:'screen'}` | **double-scaled** (bug) | pass-through — **fixed** |

If your agent passes a11y-snapshot coordinates via `mouse_click` / `mouse_drag` / `mouse_scroll` and previously compensated by dividing by the DPI ratio before sending, remove that compensation after upgrading.

### Implementation notes

- `mouse_click`, `mouse_drag`, `mouse_scroll`, `mouse_move_relative`, `mouse_down`, `mouse_up` are now projected from System B (`buildUnifiedTools`) via `projectToToolDefinition` (the same uniform path used by the window and keyboard groups in Steps 3–4).
- The projected coord-sensitive tools (`click`, `drag`, `scroll`) inject `space:'image'` as the default when the caller omits it, preserving the legacy scaling contract.
- System A handlers for these six tools are intentionally kept (Step 8 handles removal).
- Tools left on System A (no System B granular equivalent): `mouse_hover`, `mouse_double_click`, `mouse_right_click`, `mouse_middle_click`, `mouse_triple_click`, `mouse_scroll_horizontal`, `mouse_drag_stepped`.
- **`mouse_drag`**: the `x1/y1/x2/y2` convenience aliases are removed; use the canonical `startX/startY/endX/endY` (unchanged, still required). Callers already using the canonical names are unaffected.

**`mouse_scroll` — `x` and `y` are no longer required**

System A required `x`, `y`, and `direction`. In v2 only `direction` is required; omitting `x`/`y` scrolls at the screen center (safe default). Callers that always supply `x`/`y` are unaffected.

| Caller behavior | v1.x result | v2 result |
|---|---|---|
| `{x, y, direction}` | scrolls at (x,y) | scrolls at (x,y) — **unchanged** |
| `{direction}` (no x/y) | schema validation error (x/y required) | scrolls at screen center |

**`key_press` — `key` param removed from JSON-Schema `required` array**

System A's JSON schema listed `key` as required. In v2 the schema lists neither `combo` nor `key` as required (the execute body still guards the total absence and returns an actionable error). Callers supplying the `key` param are fully unaffected; the only change is that MCP-level schema validation no longer rejects a missing-key call before it reaches the handler.

| Caller behavior | v1.x result | v2 result |
|---|---|---|
| `{key: "Return"}` | runs normally | runs normally — **unchanged** |
| `{}` (no key) | schema validation error | handler-level error (actionable message) |

**`set_field_value` — category corrected from `'window'` to `'perception'`**

TOOL_META had `set_field_value` category as `'window'`; System A's `a11y_depth.ts` definition uses `'perception'`. The mismatch is corrected: the projected tool now reports `category: 'perception'`, matching the System A original. This is a routing/metadata fix with no behavioral change.

**`invoke_element` — `automationId` matching now falls back to name-based search**

The `automationId` parameter is accepted for backward-compat but the `PlatformAdapter.invokeElement` interface does not expose automationId filtering. When a caller passes only `automationId` (no `name`), the value is used as the `name` search string, which is a best-effort fallback.

| Caller behavior | v1.x result | v2 result |
|---|---|---|
| `{name: "OK"}` | name-based a11y match | same — **unchanged** |
| `{automationId: "btn_ok"}` | exact automationId match | uses `automationId` as name string (best-effort) |
| `{name: "OK", automationId: "btn_ok"}` | name + automationId match | name is used; automationId is accepted but not narrowing |

For precise automationId targeting, prefer `find_element` (which filters by automationId) followed by `invoke_element` with the found element's `name`.

**`cdp_connect` — now auto-launches a browser when none is running**

Previously `cdp_connect` only attached to an already-running Chrome/Edge process.
In v2 it auto-launches Edge/Chrome with the CDP debug port if no browser is connected.

| Caller behavior | v1.x result | v2 result |
|---|---|---|
| No browser running | error "Failed to connect…" | launches Edge/Chrome, then connects |
| Browser already running | attaches | attaches — **unchanged** |

If you previously launched the browser manually (via `navigate_browser`) before calling `cdp_connect`, that workflow continues to work. The new behavior is additive.

**`cdp_page_context` — gains an optional `selector` param**

Previously `cdp_page_context` took no parameters and always returned the full structured
interactive-element list for the page.
In v2 callers may pass an optional CSS `selector`; when present, the tool returns the
plain-text content of the matching element instead of the full element list.

| Caller behavior | v1.x result | v2 result |
|---|---|---|
| No params | structured interactive-element list | same — **unchanged** |
| `{selector: "main"}` | invalid param (ignored or error) | text content of `main` element |

Callers that pass no params are fully unaffected. The no-param path returns the same
`getPageContext()` result as before.

### Implementation notes (Step 7 — CDP / browser group)

- `cdp_connect`, `cdp_page_context`, `cdp_click`, `cdp_type` are now projected from System B
  (`buildUnifiedTools`) via `projectToToolDefinition` (the same uniform path used by Steps 3–6).
- System A handlers for these four tools are intentionally kept (Step 8 handles removal).
- **`navigate_browser` is NOT migrated.** System A's `navigate_browser` is a browser-launcher
  tool (`safetyTier 2`, `category: 'orchestration'`) that spawns Edge/Chrome with
  `--remote-debugging-port`. System B's `browser_navigate` is a within-session navigation call
  that requires a prior `browser_connect`. Projecting `browser_navigate` as `navigate_browser`
  would silently strip the launch capability and break external callers.
- Tools left on System A (no System B equivalent in `buildUnifiedTools()`):
  `navigate_browser`, `cdp_read_text`, `cdp_select_option`, `cdp_evaluate`,
  `cdp_wait_for_selector`, `cdp_list_tabs`, `cdp_switch_tab`, `cdp_scroll`.

---

## [1.0.0-autonomous] - 2026-06-03 — adaptive pipeline variant (superseded by the toolbox 1.0.0; preserved on branch `v1.0.0-autonomous`)

### Upgrading from 0.9.x

**MCP server id.** The server id has been `clawdcursor` since v0.9.0 (it
was `clawd-cursor` before that). If your editor re-prompts for every tool
call after upgrading, your allowlist entries are keyed to the old id or to
individual tool names. Switch to the **server-level wildcard**:

```
mcp__clawdcursor
```

A single wildcard entry covers all current and future tools and survives
tool renames across versions — per-tool entries like
`mcp__clawdcursor__window` silently break whenever a tool is added,
removed, or renamed.

### Added — text ↔ vision handoff in the adaptive pipeline

The pipeline now switches between text-only and vision rungs mid-task
when the verifier signals a mismatch, rather than restarting. Spatial
gestures (drag into / onto) correctly morph to the vision rung instead of
staying blind.

### Added — cost-class metadata on all 97 granular tools

Every granular tool is stamped with a `costClass` (`act` / `inspect` /
`perceive-text` / `perceive-image`). The class is exposed in the MCP
`tools/list` description prefix so external agents can select the
cheapest viable tool without reading the full schema.

### Added — desktop-survey grounding for the preprocessor

The preprocessor and decomposer now plan from live desktop perception
(open windows + OS-default handlers) instead of static app guesses.
The stay-in-target-window guardrail refuses actions against windows that
were not open when the task started.

### Added — intent-driven email compose-send

`compose-send` only auto-fires the Send action when the task description
explicitly requests sending. Tasks that ask to draft or compose leave a
pre-filled draft open instead of dispatching immediately.

### Added — CDP/DOM browser rung for the autonomous agent

For web tasks the autonomous agent can drive a dedicated, agent-owned
browser through the DOM (CSS selectors / visible text, no pixels) instead
of OCR-on-the-desktop plus coordinate clicks. The instance is launched with
its own profile so it never closes, reuses, or steals focus from the user's
own browser windows. Degrades gracefully to OCR (`read_text` / `smart_click`)
when CDP isn't available.

### Added — OCR perception on the cheap text rung

`read_text` and `smart_click` let the text model read and click webview /
canvas content via OCR — no escalation to the vision model.

### Fixed — npm package shipped without the Windows bridge + OCR scripts (critical)

`scripts/ps-bridge.ps1` (the persistent UIA bridge) and `scripts/ocr-recognize.ps1`
were never in the package.json `files` whitelist, so a real `npm install` shipped
without them. On Windows the bridge crashed on every spawn in an infinite restart
loop, leaving the whole desktop-perception layer dead — `list_windows` returned 0,
the accessibility tree was empty, OCR failed — so the agent could launch apps but
was blind. This affected every published install (0.9.7–0.9.9); it was masked in
development by `npm link`. Now `scripts/*.ps1` ships in the package.

### Added — Windows panic-stop hotkey

`scripts/install-panic-hotkey.ps1` installs a global keyboard shortcut
(default Ctrl+Alt+K) that force-kills every clawdcursor process — the daemon and
its PowerShell UIA/OCR children — instantly, for when an autonomous run misbehaves.

### Fixed — Save As filename field on Windows

The granular `set_field_value` → `invoke-element set-value` path in
`ps-bridge.ps1` lacked the composite handling added to the compound
`set_value` path in v0.9.7. The "File name:" label is a read-only Text
element; the fix resolves the writable sibling Edit control via
`LabeledBy` before writing, with a keyboard-sequence fallback.

### Fixed — CLI flags honoured in non-interactive mode

`--provider` and `--model` flags passed to `clawdcursor agent` were
silently ignored when no TTY was attached. The config-reading path now
applies CLI flags before falling back to the config file on all entry
points.

### Fixed — keyboard / typing / open_app could hang over MCP (tools-only)

Over `clawdcursor mcp` (stdio) and `agent --no-llm` (HTTP), `key_press`,
`type_text`, and `open_app` could hang indefinitely. Root cause: a latent
zombie-promise in the persistent PowerShell/UIA bridge runner — when the
bridge exited before signalling ready, the startup promise was never
settled, so any awaiter hung forever. The bridge now rejects and recovers,
and the cosmetic active-window lookup in `key_press`/`type_text` is
time-boxed so a slow or recovering bridge can never block a keystroke. The
full LLM agent path was unaffected.

### Changed — retired hardcoded in-app choreography constants

Per-app tab-order and keystroke constants (e.g. `tabsAfterRecipient`) are
removed; the pipeline derives sequencing from live accessibility-tree
inspection instead.

## [0.9.9] - 2026-05-24 — security hardening + registry perf

### Security — AppleScript backslash escaping + crypto host token (PR #136)

From a full triage of the open CodeQL alerts (only 2 were genuine; the
other 20 were by-design for a local single-user tool and were dismissed
with justifications):

- **AppleScript injection (CodeQL #61–64, HIGH).**
  `buildMacWindowTargetClause` escaped `"` but not `\` before embedding
  `processName`/`title` into an `osascript -e` double-quoted string. `\` is
  an AppleScript escape character and these fields are LLM/screen-supplied,
  so a value containing a backslash could break out of the string literal.
  Now escapes `\` then `"` at all four sites (macOS-only path).
- **Host-helper token (CodeQL #77, HIGH).** Replaced `Math.random()` (not
  cryptographically secure) with `crypto.randomBytes(24)`, and the
  check-then-write with an exclusive create (`flag: 'wx'`) that reads the
  existing token on `EEXIST` — closing a TOCTOU window.

### Performance — memoize the granular tool registry (PR #116)

`getTool(name)` resolved via `getAllTools().find(...)` and `getTools()`
re-spread all 14 `get*Tools()` sources on every call, so every single-tool
lookup (the dispatch hot path) rebuilt the entire registry. The granular
definitions are static, so they're now assembled once and cached;
`getTools()`/`getAllTools()` still return fresh copies (mutation-safe), and
`getTool()` searches the cache directly. No behavior change.

## [0.9.8] - 2026-05-24 — complete the Toolbox + registry metadata + site refresh

### Added — smart_* and URI escape hatches reach the compound Toolbox (PR #135)

Three useful granular tools were orphaned from the recommended 6-tool
compound surface; they're now wired in (cross-OS — each underlying tool was
already cross-platform, this only changes dispatch):

- **`accessibility`** gains `smart_click` / `smart_type` / `smart_read` —
  auto-fallback OCR → a11y → CDP by element text, no coordinates.
- **`system`** gains `open_uri` / `build_uri` / `learn_app` — the URI escape
  hatches (`mailto:` `tel:` `slack:` `vscode:` `spotify:` `file:` …) that
  accomplish an intent without driving UI, plus a guide-write companion to
  `app_guide`. `open_uri` dispatches via macOS `open`, Linux `xdg-open`, and
  Windows registered-handler resolution.

Safety: `safety.ts` gains matching `publicCompoundMap` + `TOOL_TIER` entries
so the new actions gate correctly on the compound path (`open_uri` /
`learn_app` → destructive, `build_uri` → read), not the `input` default.

### Changed — npm registry metadata (PR #132)

Added `mcpName: io.github.AmrDab/clawdcursor` (for the official MCP
registry), refreshed the stale package description to the current
local-MCP-server / fallback-layer positioning, and added `mcp-server` /
`gui-automation` keywords.

### Changed — website refresh (PR #134)

Hero headline restored to "A cursor and a keyboard for any AI agent";
install section rebuilt as a segmented tab bar (`npm` · Windows · macOS/Linux
· Source) with npm a first-class option; tool-surface labels aligned to the
README's Toolbox / Tools naming.

### Fixed — CI: mcp-orphan-teardown flake on Windows (PR #133)

The test is no longer skipped on Windows (the platform the orphan bug it
guards lived on). It runs with a 20s exit budget instead of 5s — tolerating
slow native-module teardown on windows runners while still catching a
genuine hang. The earlier Node-20-only skip wrongly assumed Node 22 was
immune.

## [0.9.7] - 2026-05-23 — GUI reliability + safety/efficiency tuning + npm install

First release published to **npm** — `npm i -g clawdcursor` now works on
any OS. Bundles the fixes that landed on `main` after v0.9.6.

### Fixed — Save As dialog reliability on Windows (PR #128, #122 + #123)

- **`set_field_value` on a ComboBox+Edit composite** (e.g. the Save As
  filename field) returned `set_field_value failed for 'undefined'`. Fixed
  with a PS-level inner-Edit-child retry plus a TS keyboard fallback that
  targets the widest-bounds element sharing the name (the input, not the
  label) when ValuePattern is absent (Win11 XAML dialogs).
- **Clicks could land on a background window** when a dialog sat over
  another window (focus/DPI race). `WindowsAdapter.mouseClick` now calls
  `ensureForegroundAtPoint(x, y)` first — `WindowFromPoint` →
  `GetAncestor(GA_ROOT)`, a no-op fast path when already foreground, else
  the `AttachThreadInput` + `SetForegroundWindow` dance to beat the
  Windows foreground lock.
- #121 (triple_click in Save As) was reviewed and intentionally **not**
  changed: `mouse_triple_click` is documented as "selects a paragraph",
  so rerouting it to Ctrl+A globally would break that contract elsewhere.

### Fixed — safety gate no longer flags typed prose (PR #127, #124)

The destructive-label patterns (`\bsend\b`, `\bconfirm\b`, …) are meant
for the label of a control being *activated* (clicked/invoked), but the
MCP gate also matched them against the `text` payload of typing tools.
Typing "…verification to confirm reliable automation" tripped a confirm
gate. Fixed by skipping the patterns for typing canonical tools
(`type_text`, `cdp_type`) via a `TYPING_TOOLS` denylist — click/invoke
label safety (incl. `cdp_click` by visible text) is fully preserved.

### Added — explicit token-cost hierarchy in the agent prompt (PR #129)

`buildSystemPrompt` (also served to external agents via
`get_system_prompt`) now states the cost ladder so any agent climbs
cheap→expensive deliberately: act (click/type/key) < inspect
(find_element/get_element) < read a11y tree / OCR (read_screen) <
screenshot. Reinforces "read the attached a11y snapshot before spending
a screenshot."

### Security — qs DoS bump (PR #126)

`qs` 6.14.2 → 6.15.2 (transitive via express/supertest) — patches a
remotely-triggerable `qs.stringify` DoS.

### Added — npm install + website/README npm one-liner

`clawdcursor` is now published to npm. README Quickstart and the website
Install section lead with `npm i -g clawdcursor` (with the macOS
native-helper note); the OS installer scripts remain for the
clone-build-link path that handles the macOS native build automatically.

## [0.9.6] - 2026-05-22 — key_press crash fix + auth-hardening + docs catchup + CI stabilization

### Fixed — `key_press` crashed on non-printable keys (PR #125, fixes #120)

A live test driving the compact MCP surface end-to-end (Outlook email +
Paint drawing, tools only) surfaced that `computer.key` /
`key_press` threw `Cannot read properties of undefined (reading
'toLowerCase')` on `Backspace`, `Enter`, `Tab`, `Delete`, and `Ctrl+*`
combos. Root cause: `normalizeKey()` in `src/platform/keys.ts`
called `.toLowerCase()` on its argument without guarding against
non-string / empty input, so any code path that reached it with an
unexpected value crashed instead of degrading gracefully.

`normalizeKey()` now validates its input and throws a clear,
debuggable error (`expected a non-empty string`) instead of a cryptic
`TypeError`; `native-desktop.ts` guards the parsed-key path the same
way. The fix sits on the shared `NativeDesktop` path that
`computer.key` traverses on **all three platforms** (Windows, macOS,
Linux). Test coverage: 9 cases at
`src/__tests__/keys-normalization.test.ts` covering valid combos plus
empty/undefined/non-string inputs. Thanks to first-time contributor
@xxiaoxiong.

### Docs — `Toolbox` / `Tools` naming + restored action-enum tables (PR #111)

The repositioning in #93 inadvertently stripped the per-toolbox action
enum tables that v0.9.3 shipped. Readers landing on the post-v0.9.4
README saw vague descriptions like *"computer — Mouse, keyboard,
screenshot. Raw I/O."* with no way to discover the ~70 verbs each
compound tool actually exposes short of querying `tools/list`. The
tables are restored verbatim from v0.9.3, and the two sections are
labeled **`Toolbox` — 6 compound tools (recommended)** and **`Tools`
— 97 granular primitives** to make the catalog choice unambiguous.

### Security — dashboard cookie auth instead of inline-JS token injection

The dashboard at `/` no longer injects the bearer token into client
JS. The previous flow set `var __TOKEN = '__CLAWD_TOKEN_PLACEHOLDER__'`
in the served HTML so dashboard JS could send `Authorization: Bearer`
on `/mcp` calls — which meant any future XSS, a malicious browser
extension, or a host misbind to a non-loopback address could exfiltrate
the live token and execute the full MCP tool catalog.

The server now sets `clawdcursor_token` as a `httpOnly` + `sameSite:
strict` cookie when serving `/`. Dashboard JS no longer carries the
token at all; `fetch('/mcp', …)` relies on the browser auto-attaching
the cookie on same-origin requests. The auth gate at
`src/surface/http-utility.ts` accepts both `Authorization: Bearer`
headers (used by external tooling) and the cookie (used by the
dashboard) — backward-compatible for any script that authenticates by
header.

### Security — `requireAuth` no longer silently accepts on-disk token rotation by default

`requireAuth` previously fell back to reading `~/.clawdcursor/token`
when the incoming token didn't match the in-memory token. That allowed
any process with write access to that file to rotate the auth token
and gain MCP access immediately without restarting the daemon.

Drift acceptance is now opt-in via `CLAWD_ALLOW_DISK_TOKEN_DRIFT=1`.
The default is fail-closed: a request whose token doesn't match the
in-memory token is rejected, regardless of what's on disk.

**Backward-incompatible** for any tooling that rotated the disk token
to authenticate against a running daemon. Set
`CLAWD_ALLOW_DISK_TOKEN_DRIFT=1` to restore the previous behavior.

### CI — global nut-js mock for Linux runners

`tests/vitest.setup.ts` wires a global mock for `@nut-tree-fork/nut-js`
so vitest can boot on Linux CI runners that don't have libXtst /
libxdo installed. Existing per-file `vi.mock('@nut-tree-fork/nut-js',
…)` declarations continue to override the global, so no existing
test behavior changes. Method names in the global mock match
production usage in `src/platform/native-desktop.ts` (`mouse.click`,
`screen.grabRegion`, etc.) so the global is a usable fallback for
new tests.

### CI — skip `mcp-orphan-teardown` on Windows + Node 20.x (PR #118)

`tests/mcp-orphan-teardown.test.ts` failed intermittently on the
`windows-latest / Node 20.x` matrix slot — always with `process did
not exit within 5000ms`, always passing on rerun. Same failure family
as the existing headless-Linux skip: `clawdcursor mcp` loads heavy
native modules (nut-js, sharp's libvips, playwright) whose teardown
doesn't finish within the 5s exit budget on Node 20 specifically
(Node 22.x tightened process-exit semantics, so the contract holds
there). The test now skips on Windows + Node 20.x, preserving coverage
on macOS, Linux-with-display, and Windows + Node 22.x.


## [0.9.5] - 2026-05-21 — repositioning + compact `task` fix + macOS Tahoe silent screenshots + npm publish prep

Three threads landed: a documentation reframe so the README finally
matches what the product actually is, a real ship-bug fix for one of
the six headline compact tools, and a macOS 26 Tahoe compatibility
fix. Also: package metadata is now npm-publish-ready.

### Added — README + homepage repositioning (PR #93)

After v0.9.4's live tests confirmed external LLMs (Sonnet driving the
compact MCP surface) consistently passed real tasks via the MCP
catalog, the documentation now leads with that fact instead of the
"skill, not an app" framing.

- Old tagline: *"A cursor and a keyboard for any AI agent on a real desktop."*
- New tagline: **"The local MCP server that gives any agent safe desktop control."**

Above-the-fold opening triplet now names the three defensible
architectural claims: **no cloud / no telemetry by default**, **single
`safety.evaluate()` chokepoint** every tool call routes through, and
**bearer-token auth on every HTTP request**. Homepage (docs/index.html)
mirrors the README changes.

### Fixed — compact `task` compound returns `success: false` on success (PR #110)

The compact `task` action — one of the six headline tools — routes
through `delegate_to_agent`, which polls `agent_status` until idle
and then reads `data.lastResult` to report `{success, verified, steps,
lastAction}` to the caller.

But `AgentState` had no `lastResult` field (`src/types.ts:80`). After
`executeTask()` finished, the result was returned to the direct caller
but never written onto state. The poll-then-read path saw `undefined`
and reported `{success: false, steps: 0}` on every completed task —
including the successful ones. One of the six headline tools was
silently broken in v0.9.4.

Fix: `AgentState` now has `lastResult?: TaskResult`. `executeTask()`
snapshots the result onto `state.lastResult` immediately before
resolving. Cleared at task start so pollers can't read stale data
while a new task is in flight. Test coverage: 4 new tests at
`src/__tests__/agent-last-result.test.ts`.

### Fixed — silent screenshots on macOS 14+ via ScreenCaptureKit (PR #109)

macOS 26 Tahoe added a "screen captured" white-flash animation that
fires whenever any process hits the screencapture coordinator daemon —
including the deprecated `CGWindowListCreateImage` API our
`ScreenshotHelper` was using. For an agent tool that screenshots
dozens of times per session, every flash was both visually disruptive
and a privacy signal users didn't need to see for legitimate
automation.

New `captureFullScreenSCK` + `captureWindowSCK` functions use
ScreenCaptureKit (macOS 14+) which Tahoe's flash hook does NOT
intercept. JSON output shape preserved byte-for-byte; deployment
target stays `.macOS(.v12)` via runtime version gate. Falls back to
the existing CG path on macOS 12-13 where CG is still silent.

### Added — `prepare` script for clean npm publish

`package.json` now has `prepare: tsc && node dist/postbuild.js`. The
npm `prepare` lifecycle runs on `npm pack` / `npm publish`, so the
published tarball always reflects the current source rather than
shipping a stale `dist/` from the developer's last `npm run build`.

### Fixed — installer no longer destroys user state on dirty tree (PR #108, backfilled to v0.9.5)

The `irm https://clawdcursor.com/install.ps1 | iex` and equivalent
`curl … | bash` paths previously did a `git checkout && git pull` and,
on any non-zero exit, ran `rm -rf $INSTALL_DIR` and re-cloned from
scratch. Any uncommitted work in the user's tree — feature branches,
dirty edits, untracked scratch files — was destroyed with no consent
and no recovery path. The error message also lied about the cause: a
dirty tree, a missing ref, or a diverged branch all surfaced as
"Download failed. Check your internet and try again."

Both installers now refuse to update a dirty tree, surface the real
`git` stderr on failure, and never delete `$INSTALL_DIR` without
explicit user action. `install.ps1` also dropped UTF-8 em-dashes in
comments to fix a Windows-PowerShell-5.1 ANSI-decoding parser issue.

### Notes

- **macOS users installing via `npm i -g clawdcursor`**: the Swift
  native helper (ClawdCursor.app) isn't pre-built in the npm tarball.
  After install, run `cd $(npm root -g)/clawdcursor && bash native/build.sh && clawdcursor grant`
  to build it. Or use the existing `irm | iex` installer which handles
  this automatically. Fixing the npm-direct macOS path is on the
  v0.9.6 list.
- Closed PR #94 (diagram improvements) — its scope was a subset of
  #93's; the diagram updates folded in via the rebase.


## [0.9.4] - 2026-05-20 — external-agent reliability + browser DOM reachability

Two threads of work landed: a batch of reliability fixes surfaced by
an end-to-end live test (Sonnet driving clawdcursor over MCP-HTTP
against the public benchmark exam at clawdcursor.com/tests), and the
first round of fixes to the external-agent UX gap that test exposed.

### Live test summary

The exam at `192.168.1.127:8000` (14 desktop-control tasks: clicks,
drags, hover, double/right-click, typing, scroll-to-find, bezier path,
keyboard combo, multi-step workflow) was passed end-to-end by Sonnet
driving the compact MCP surface. Three runs:

- baseline (no hierarchy prompt): grade A, 39 screenshots, 2 a11y calls
- hierarchy prompted (no CDP fallback yet): grade A, 39 screenshots, 0 a11y successes — proved the underlying tools were canvas-blind
- post-CDP-fallback + `--compact`: ~20 CDP DOM hits including ★TARGET in the scroll-to-find task (saved ~285 wheel-scroll calls)

### Added — `clawdcursor agent --compact` (PR #106)

Previously the 6-compound MCP surface (`computer`, `accessibility`,
`window`, `system`, `browser`, `task`) was only reachable via
`clawdcursor mcp --compact` (stdio, for editor integrations). The
HTTP-MCP daemon at `:3847/mcp` was hard-coded to serve all 97 granular
tools — which silently broke the README's "6 compact tools" pitch for
any external agent connecting over HTTP. `clawdcursor agent --compact`
(or `CLAWD_MCP_COMPACT=1`) now exposes the same compound surface over
HTTP. Default stays granular because the daemon dashboard at `/` calls
9 granular tool names directly (`scheduled_task_*`, `agent_status`,
`submit_task`, `favorites_*`, `logs_recent`) — flipping the default
will follow once those calls migrate to the compound `system` action
vocabulary.

### Added — CDP DOM fallback in `find_element` + `read_screen` (PR #107)

Edge / Chrome UIA trees stop at browser chrome — single-page apps and
in-page DOM widgets are invisible to pure UIA queries. When the focused
window is a recognised browser and clawdcursor's CDP driver is
connected, `find_element` and `read_screen` now also query the DOM via
`document.querySelectorAll('a, button, input, …, [aria-label], [role]')`
and fold the matches into the response. `find_element` flags CDP
results with a `(via CDP DOM; coords are viewport-relative)` header;
`read_screen` appends a `BROWSER DOM` section side-by-side with the
UIA tree. The smart-layer (`smart_click` / `smart_read` / `smart_type`)
already had this fallback; the granular tools that external agents
prefer when explicitly told "a11y first" did not. Now they do.

**Known limit.** CDP DOM only sees standard HTML elements. Canvas-
rendered content (shapes drawn via 2D context or WebGL) remains
vision-only and requires `computer.screenshot` + pixel coordinates.
This is a platform limit, not a tool limit — `querySelectorAll` cannot
enumerate pixels.

### Fixed — pipeline ladder climbs past rung LLM errors (PR #104)

`src/core/pipeline.ts` previously treated any "aborted" failure string
as a hard user-abort, so a transient LLM timeout on the blind rung
collapsed the whole chain — vision was effectively dead code on slow
or flaky providers. Replaced the stringly-typed branch with a
`RungFailureCategory` tagged-union (`user_abort` / `rung_llm_error` /
`agent_gave_up` / `verifier_rejected` / `config_missing` /
`anti_pattern` / `infra_error`) and a `categorizeFailureReason` mapper
as the single source of truth. Chain-abort gate hard-aborts only on
`user_abort`, `infra_error`, `anti_pattern`, or high-confidence
`verifier_rejected`; everything else escalates to the next rung.

Verified live: pointing the daemon at an unreachable LLM URL produced
`blind → hybrid → vision` rung attempts where the previous chain-abort
gate stopped after rung 1. Also fixed a related phantom-success bug
where aggregate accounting could mark a task `success: true` when every
rung had failed with `rung_llm_error`. 4 integration tests +
7 mapper unit tests added at `src/__tests__/pipeline-chain-abort.test.ts`.

### Fixed — blind-mode coordinate-click guardrail (PR #103)

The autonomous agent's blind rung (a11y-only, no screenshots) was
emitting raw `mouse_click(x, y)` calls with hallucinated coordinates
when the a11y tree didn't contain the LLM's target — a live test
observed it walking through an exam UI by guessing positions until the
verifier's 0.65-confidence rejection finally fired. New block at
`src/core/agent-loop/agent.ts:531-587`: when `mode === 'blind'` and no
a11y-aware selector (`invoke_element`, `set_field_value`,
`focus_element`, `a11y_select`, `a11y_toggle`, `a11y_expand`,
`a11y_collapse`, `wait_for_element`, `find_element`) succeeded in the
prior 2 turns, raw coordinate clicks are refused with a structured
tool-result that points the LLM at the recovery options
(`cannot_read` or `screenshot`). 4 regression tests at
`src/__tests__/blind-coord-click-guard.test.ts`.

### Fixed — CLI `--text-model` / `--api-key` / `--base-url` ignored (PR #105)

The boot banner read these flags through `resolveConfig`
(`src/llm/config.ts:203`) and proudly printed
`Using externally configured models: text=X`, but the runtime agent
loop read from `loadPipelineConfig` (`src/surface/doctor.ts:1636`)
which only consulted `.clawdcursor-config.json` — so the very next log
line was `pipeline.start … models=text=off`. `loadPipelineConfig` now
accepts an optional `ResolvedConfig` overlay; fields tagged
`source === 'cli'` override disk values. Precedence preserved
(CLI > project > user > env > autodetect > default). The contradictory
double banner (`No AI providers found` immediately followed by
`Using externally configured models`) is also gone — the
auto-detection branch is skipped when CLI flags already supply LLM
wiring. 5 regression tests at
`src/__tests__/load-pipeline-config-overlay.test.ts`.

### Fixed — `smart_click` candidates + macOS multi-window + open_url tier + a11y description fallback (PR #102, closes #101)

Four issues from issue #101:

- `smart_click` now returns a structured failure payload
  `{error, reason, target, candidates, tried, elapsedMs, isError: true}`
  instead of bare timeout strings. Callers that hit an ambiguous target
  can disambiguate from the candidate list; deadline-aware budget
  replaces the bare `Promise.race` that previously swallowed diagnostic
  state. New tests at `src/__tests__/smart-tools.test.ts`.

- macOS `focus_window` now disambiguates among multiple windows of the
  same process by title — `scripts/mac/_window-picker.jxa` plus a
  `scoreWindow()` heuristic that deprioritises tray-style popovers
  (Xcode "Downloads", etc.).

- `open_url` was filtered out of the act-only safety tier; the
  `safetyTier: 2 → 1` change in `src/tools/extras.ts:523` restores it.

- A11y element labels now fall back through `name → description →
  value → ''` so macOS apps that put their visible text in
  `AXDescription` (Xcode, others) render with something meaningful
  instead of `"missing value"`. `formatElement()` helper in
  `src/tools/a11y.ts:25-30`.

### Repo hygiene

Closed security-audit issue #13 with the per-commit fix-mapping comment.
Rejected SafeSkill scanner PR #92 (the 20/100 "Blocked" badge was
based on a heuristic that flags ANSI terminal color escapes as
obfuscated content — see `src/surface/cli.ts`, `src/surface/doctor.ts`,
etc. for the 58+ legitimate ANSI escapes). Closed issue #101.

Five dependabot bumps landed: `tsx` 4.21→4.22, `ws` 8.20.0→8.20.1
(security patch), `croner` 9→10 (major, breaking change does not
affect this codebase — only `?` wildcard semantics changed),
`eslint` group +3 updates, `@types/node` 25.7→25.9.


## [0.9.3] - 2026-05-16 — tool-layer fixes + live-test report

Three critical tool-layer fixes surfaced by a deep audit + a Windows
encoding bug spotted during an end-to-end live test (run by an LLM
driving the compact MCP surface from Claude Code). Also: README hero
no longer leads with "fallback only" framing — that discipline stays
in SKILL.md (where it belongs for AI agents) and in a new "When NOT
to use it" section in the README body.

### Fixed — Linux SIGSEGV on MCP stdin teardown (carried from `3fc76b8`)

Calling `process.exit()` synchronously inside a stdin `'end'` event
handler segfaulted on Linux because libuv was still unwinding the
stream read handle. `releaseMcp` now guards against double-fire and
defers exit via `setImmediate`. Fixes the cross-platform CI on
ubuntu-latest (Node 20 + 22).

### Fixed — `navigate_browser` PowerShell shell injection (Win32 branch)

`src/tools/orchestration.ts` interpolated the URL into a
`Start-Process … -ArgumentList @(…,"${url}")` PowerShell command. A URL
containing `")` or `$()` or backticks could escape the quoting and
execute arbitrary PowerShell. Replaced with a direct `execFile()`
against `msedge.exe` resolved from standard install locations — no
shell shim, argv is safe. macOS and Linux branches already used
argv-form `execFile` and were not affected.

### Fixed — `screenshot_full` MIME type lied

`src/tools/agent.ts` declared `mimeType: 'image/png'` and described the
output as base64 PNG, but `captureForLLM()` returns JPEG by default
(or PNG only when `CLAWD_SCREENSHOT_FORMAT=png`). Any client that
decoded the bytes by the advertised type silently corrupted. The
`image.mimeType` field now follows the actual `frame.format`; a new
`format` field in the metadata block lets clients double-check.

### Fixed — `learn_app` silent no-op

The handler returned `{saved: true}` even when neither save branch
executed (e.g., the caller supplied only `processName`). Now tracks
`wroteLesson`/`wroteGuide` flags and returns
`{saved: false, reason: …, isError: true}` when nothing was persisted.
New regression-guard test at `agent-tools.test.ts`.

### Fixed — Windows window-title UTF-8 corruption

Confirmed live: every `window.list`/`window.active` call returned
non-ASCII characters in window titles as `?` or `�` (the Unicode
replacement character). Root cause: `scripts/ps-bridge.ps1` and
`scripts/ocr-recognize.ps1` did not set `[Console]::OutputEncoding`,
so PowerShell wrote in the system code page (Windows-1252 in most
locales) while Node decoded as UTF-8. Both scripts now force UTF-8 on
stdin/stdout and `$OutputEncoding`. Same fix benefits OCR text capture
of non-ASCII content (emoji, accented characters, CJK).

### Fixed — compact `direction` enum dropped `scroll_horizontal` values

`buildCompoundSchema` in `src/tools/compact.ts` was first-wins on
field names across delegates: `mouse_scroll` declared
`direction: ['up','down']` first and won, so `mouse_scroll_horizontal`'s
`['left','right']` was silently invisible on the compact surface. An
LLM calling `computer({action:'scroll_horizontal', direction:'left'})`
was violating the published schema. The merge now unions enum values
across delegates.

### Improved — `task` and `delegate_to_agent` descriptions lead with the daemon requirement

Both tools return ECONNREFUSED (or "no agent") when called from a
stdio MCP host (Cursor, Claude Code, Windsurf) because they HTTP-call
`127.0.0.1:3847/mcp` on the daemon. Their descriptions now lead with
**Requires the `clawdcursor agent` daemon to be running** and tell
the consumer how to start it.

### Repositioned — README hero

The "Use as a fallback, not first choice" callout no longer sits in
the README hero. The same discipline stays in SKILL.md (the AI-facing
manual, where it correctly disciplines agent behavior) and in a new
"When NOT to use it" subsection inside README's `Why Clawd Cursor`
block. The hero now leads with what it does. SKILL.md frontmatter is
unchanged — it still leads with the strict 4-gate for agent
consumers.

### Added — live test report

`docs/internal/0.9.2-live-test-2026-05-16.md` documents a full
end-to-end test of clawdcursor 0.9.2, run by an LLM consuming the
compact MCP surface from Claude Code. Covers every compact compound,
the HTTP MCP transport via a parallel daemon, what worked, what
surprised, what's broken. Reference artifact for the trust story —
something a curious visitor can read to see "yes, this has been
actually tested by an AI agent driving a real desktop."

### Internal — security audit reply draft

`docs/internal/issue-13-reply-draft.md` is a draft response to the
long-open security audit issue, listing what has landed in 0.9.x to
address each item. Maintainer reviews + edits + posts to GitHub.

### Test coverage

51 test files, 813 tests pass (was 812 — `+1` new regression guard for
`learn_app`'s no-payload case). Typecheck clean. Lint stable at 18
pre-existing warnings.

## [0.9.2] - 2026-05-15 — reliability + scanner-friendliness

Multiple fixes and a refactor consolidated into one release.

### Fixed — recycled-PID false positives in single-instance lock

User-reported on Windows 11 + Claude Code: `/mcp` reconnect
intermittently failed with `Failed to reconnect to clawdcursor: -32000`,
and once it broke, every subsequent reconnect failed too — until the
user manually killed zombie node processes and
`rm ~/.clawdcursor/mcp.pid`.

`isProcessAlive(pid)` used `process.kill(pid, 0)`, which on Windows is
fooled by PID recycling: once the dead clawdcursor's PID was reassigned
to any other live process (chrome, svchost, anything), the lockfile
permanently looked "live" and refused all future spawns. The lockfile
also stored only a bare integer PID, leaving no way to disambiguate.

`~/.clawdcursor/{start,mcp,serve}.pid` is now JSON with schema version,
PID, **process start time**, and mode. `claimPidFile` requires the
recorded start time to match the OS-reported start time of the live PID
(±5 s tolerance for OS reporting jitter) before treating it as a real
duplicate. Implementation extracted to `src/surface/pidfile.ts` with
unit-test coverage. Legacy bare-integer lockfiles are treated as stale
on first read (silent backwards-compat — the old format can't be
trusted anyway).

### Fixed — orphan MCP processes block reconnect

When an editor host exited without reaping its `clawdcursor mcp` child,
the orphan kept running with no usable stdio but legitimately matched
the lockfile. The `mcp` command now treats stdin EOF / close / error as
a hard exit signal: when the parent's stdio pipe closes, the orphan
releases its lockfile and exits cleanly. Deterministic on every
platform — no polling, no parent-PID inspection.

### Fixed — `clawdcursor uninstall` silently failed to kill running processes

The uninstall command's pidfile fallback (`src/surface/cli.ts`) still
parsed the lockfile with `parseInt`, which against the new JSON format
(`{"v":1,...}`) returns `NaN`, silently skipping the kill. A user
running `clawdcursor uninstall` while a clawdcursor process was alive
would end up with deleted config + orphaned process. Now uses the
shared `readPidLoose` helper that handles both new JSON and legacy
bare-int formats.

### Fixed — dashboard credential redaction silently broken since 0.7.x

`looksLikeCredential` in `src/surface/dashboard.ts` is supposed to
hide password-shaped strings (`password: secret`, `Bearer xxxx`, etc.)
from the task-history UI. The patterns were declared inside an outer JS
template literal, so the single backslashes in `\s` and `\S` were
silently dropped at parse time — the runtime regex matched literal `s`
and `S` characters instead of whitespace. **No password the regex was
designed to catch was actually being caught.** Patterns now use `\\s` /
`\\S` in source so the emitted JS gets the correct escapes; verified
end-to-end with a runtime regex eval.

### Refactor — migrate ANSI escape codes to picocolors

Replaced 58 inline `\x1b[NNm` ANSI styling literals across
`src/surface/{cli,doctor,onboarding,readiness}.ts` and
`src/core/observability/logger.ts` with `picocolors` calls. Same visual
output (picocolors emits the same standard ANSI codes at runtime, with
semantic close codes — `[22m` for bold-off, `[39m` for color-default —
instead of heavy-handed `[0m` everywhere, which actually composes
better when colors nest).

Motivation: third-party static analyzers (SafeSkill etc.) flagged
inline `\x1b` hex escapes as "potentially obfuscated content" — a
malware-detection heuristic that doesn't account for the fact that any
CLI with colored output uses exactly that syntax. Routing through
picocolors moves the escape codes into a vetted dependency, so source
scanners no longer see them as suspicious literals. Added
`picocolors@^1.1.1` (zero-deps, ~3 KB).

The logger's `C` color table is now keyed to picocolors style
functions instead of raw escape strings; `colorize`, `layerTag`,
`mapStrategyTag` updated accordingly. The ANSI-stripping regex in
`pad()` is built from `String.fromCharCode(27)` instead of `\x1b` so
the source itself carries no hex escape.

Platform-layer control-char sanitization regexes (`/[\r\n\t\x00-\x1f]/`)
in `src/platform/*.ts` are intentionally **not** migrated — those are
input filters, not styling, and aren't what static analyzers were
flagging as critical.

### Docs — SKILL.md frontmatter leads with FALLBACK ONLY

The frontmatter `description` field — what skill registries and AI
tool indexes display before an agent opens the file — now leads with
"FALLBACK ONLY" + the explicit numbered 4-gate (native API → CLI →
file edit → existing browser automation), instead of the softer "skill
of last resort that gives AI agents eyes…" wording that front-loaded
the capability claim. The body content already had the same 4-gate
(lines 46–54 and 197–208); this aligns the frontmatter with that body
messaging. PR #95.

### Internal — release-time version sync

`scripts/sync-version.ts` reads `package.json` at release time and
propagates the version into `SKILL.md` frontmatter, `docs/index.html`
hero/footer, and the install script header pins. Wired into npm's
`version` lifecycle hook so `npm version <bump>` updates everything
in one shot. Removes drift opportunity between `package.json` and the
website / SKILL frontmatter that previously had to be hand-synced.

### Internal — tool-count cleanup

User-visible runtime output and the marketing site previously claimed
89 or 93 tools in places where the actual catalog was 97. `doctor.ts`
post-success panel and `docs/index.html` hero/spec/mode-stats now match
the registry. Historical "What's new" entries (e.g. v0.9.0's "89
granular + 6 compact") are left as-is — they're accurate to the
release they describe.

### Migration

No action needed for fresh installs. A user already on a broken
PID-lock state should update, then a single `rm ~/.clawdcursor/mcp.pid`
(or `clawdcursor stop`) clears the legacy lockfile the prior version
left behind. From then on the new code self-heals.

## [0.9.1] - 2026-05-14 — compose-send fix + scheduled tasks

A user-reported regression on macOS plus a long-missing daemon feature. No
breaking changes; safe upgrade from v0.9.0.

### Fixed — compose-send playbook (real user-reported bug)

A v0.9.0 user on macOS asked "open mail app and send an email to X
introducing yourself." The trace reported `✅ done · path=playbook · 2/2
subtasks · $0.0000`, but the actual send was broken: the body landed in
the wrong field (and/or merged with the subject field). **No LLM was
called and no vision fallback ever fired** — the bug was 100% in the
deterministic playbook plus a verifier bypass that let the playbook
self-certify. Three layered fixes:

- **Platform-aware Tab count after recipient** in
  `src/tools/playbooks/compose-send.ts`. The previous code fired TWO Tabs
  after typing the recipient, assuming every mail app shows Cc/Bcc inline.
  macOS Mail.app's default layout has Cc/Bcc collapsed — Tab order is
  `To → Subject → Body`. Two Tabs overshot Subject and landed on Body.
  New: 1 Tab on darwin/linux, 3 Tabs on win32 (Outlook desktop default),
  via a `tabsAfterRecipient()` helper. Documented per-platform in the
  module header.
- **Decoupled the post-subject Tab from `if (subject)`**. The advance to
  Body now fires unconditionally so a task with no explicit subject (the
  user's "introducing yourself" case) still lands the body in the right
  field instead of typing it into whatever the previous Tab happened to
  leave focus on.
- **Removed playbook exemption from the verifier** in
  `src/core/pipeline.ts:649-655`. The router exemption stays (router has
  its own window-list-diff evidence). Playbooks now go through the
  ground-truth verifier like every other rung — the rich `send_email`
  task assertions (`compose_closed` via full window list, `recipient_visible`,
  `not_just_saved_as_draft` anti-signal) were designed for exactly this
  bug class but couldn't catch it because they never ran. Verifier is
  <500ms; soft-fail-on-low-confidence policy stays in place for legitimate
  idempotent operations.
- **Better summary line**: `compose-send: to=… subject=… body=…ch
  tabs-after-to=…` now reports parsed field state and platform Tab count
  in the trailing PIPELINE_DONE line. Empty subject was the original
  diagnostic signal in the user-reported bug — now it's visible at a
  glance.

### Added — Scheduled tasks (new feature, requested)

Cron-driven recurring tasks that fire through the same agent pipeline as
`submit_task`. Persisted across daemon restarts. **Dashboard gets a new
⏰ Scheduled tab** with cron + task inputs, an active-schedule list, and
per-row pause / delete buttons.

- **`src/tools/scheduler.ts`** — 4 new MCP tools:
  - `scheduled_task_create({ task, cron, tz? })` — validates the cron up
    front (`croner`), persists, registers an in-process cron job that
    dispatches via `agent.executeTask`.
  - `scheduled_task_list()` — returns every persisted task with run /
    skip / lastError counters and a computed `nextRun` ISO timestamp.
  - `scheduled_task_delete({ id })` — unregisters + removes from disk.
  - `scheduled_task_toggle({ id, enabled })` — pause/resume without
    deleting; disabled tasks stay persisted but their cron job is
    unregistered.
- **Storage**: `~/.clawdcursor/scheduled-tasks.json`. Path is computed
  dynamically (honors `CLAWD_HOME`) so tests and forks can redirect.
- **Reentrancy**: if a tick fires while the agent is busy, the task is
  skipped and `skipCount` increments. No queue, no pile-up. Predictable.
- **Boot lifecycle**: `clawdcursor agent` calls `initScheduler(agent)` on
  startup (only when an LLM is configured — the scheduler requires the
  autonomous agent to dispatch into). Daemon shutdown calls
  `stopScheduler()` to cleanly unregister all jobs.
- **Auth**: every scheduler tool sits behind the same bearer-token gate
  as the rest of the MCP HTTP surface (`/mcp` already wraps `requireAuth`).
- **Dependency**: adds `croner@^9.1.0` (zero-dep cron parser, ~7 KB).

### Stats

- Tool count: **89 → 93** (+4 scheduled_task_* tools)
- Tests: **759 → 776** (+5 playbook tests + 14 scheduler tests, all green)
- Schema snapshot regenerated.

### Migration

None. Drop-in upgrade from v0.9.0.

---

## [0.9.0] - 2026-05-14 — Architecture redesign + guides marketplace

The largest release since v0.7. Net change vs v0.8.17: **−10,200 LOC, +14 new MCP tools, one protocol instead of two, five directories instead of seven**, plus a Reflector feedback channel that closes the loop between verifier signals and planner decisions, plus a public guides marketplace where community-contributed app knowledge ships independently of the binary.

### Architectural rewrite

- **One protocol, two transports.** REST surface (`/task`, `/tools`, `/execute/:name`, `/favorites`, `/learn`, `/screenshot`, `/abort`, `/confirm`, `/logs`, `/task-logs`) is gone. Every former REST endpoint is now an MCP tool. The HTTP daemon serves stateless MCP at `POST /mcp` alongside `/health`, `/stop`, and `/` (dashboard).
- **Five directories under `src/`.** `core/` (agent loop + pipeline + verifier + safety + skills), `tools/` (one registry, 89 granular + 6 compound), `platform/` (Windows / macOS / Linux X11 / Linux Wayland adapters + Swift host app), `llm/` (providers + credentials + knowledge), `surface/` (CLI + MCP server + dashboard). One concern per directory, no upward dependencies.
- **Legacy cascade removed.** The v0.7-era cascade (`computer-use.ts`, `ai-brain.ts`, `action-router.ts`, `generic-computer-use.ts`, 14 more modules — ~12 k LOC) deleted along with the `--legacy` flag and `_executeTaskInternal`. Tag `v0.8.17-legacy` preserves the cascade for emergency cherry-pick.
- **CLI verb rename.** `clawdcursor start` → `clawdcursor agent`; `clawdcursor serve` → `clawdcursor agent --no-llm`. Old verbs still work as deprecation aliases through 0.9.x; removed in 0.10.

### Reflector feedback (CLAWD_REFLECTOR=1)

The verifier now produces structured `ReflectionFeedback` with typed `Cause[]` and an optional `suggestedStrategy`. Six cause kinds: `no_pixel_change`, `wrong_window_focused`, `modal_intercept`, `a11y_target_missing`, `webview_blind`, `partial_text_match`. The pipeline ladder reroutes based on the dominant cause instead of just rolling down — `webview_blind` jumps straight to vision, `modal_intercept` retries after dismissal. Behind a feature flag for one cycle; default-on in 0.9.1 if telemetry is positive.

### Safety + correctness

- **Five tools promoted to Tier 2 (mutation)** after an external audit: `open_file`, `open_url`, `open_uri`, `navigate_browser`, `write_clipboard`. Each can trigger arbitrary OS handlers, network egress, or clipboard hijack — Tier 1 understated the risk.
- **Sensitive-app safety gate now actually elevates** instead of just logging. Clicking inside Outlook / 1Password / Mail / banking / private-messaging with no target label → `confirm` (not `allow`).
- **App-pattern data consolidated** into `src/core/app-categories.ts`. Single source of truth for the WebView2 settle list + sensitive-app list. The autonomous pipeline never imports it.
- **Stateless MCP HTTP transport.** Per-request transport lifecycle, `enableJsonResponse: true` so clients receive plain JSON-RPC instead of SSE event-stream framing they choke on.

### Agent-loop reliability

- **Soft-fail subtask policy.** Low-confidence verifier rejection (< 0.5) on a single subtask logs a warning and continues. Idempotent operations like "create new canvas" after `open_app("Paint")` (pixel-change zero because Paint already opened blank) no longer kill the chain at subtask 2.
- **Runaway guard on consecutive no-tool-call turns.** Three turns of degenerate model output (e.g. Kimi hitting `max_tokens` with token-loop garbage) trigger a clean rung exit instead of burning the full 5-minute task timeout.
- **Kimi `moonshot-v1-*` prose-tool-call parser updated** for the new `functions.NAME:N->{_{...}}` format the model now emits.
- **Per-task PIPELINE_DONE footer always fires** with `success/failed (reason) · path · N/M subtasks · $cost · duration`. Was missing on chain-abort + isAborted paths.
- **DPI mouse-scale fix.** Both stdio MCP and `clawdcursor agent` now use `physical/image` as the mouseScaleFactor source. Vision-driven clicks land where intended on HiDPI Windows / Retina macOS instead of being 2× too far towards top-left.
- **DPI info injected into agent prompt** so models that try to "help" by self-scaling don't pre-multiply.

### Tools

- **Tool count 75 → 89.** Fourteen new MCP tools absorbed the former REST endpoints + the marketplace surface: `submit_task`, `abort_task`, `agent_status`, `screenshot_full`, `favorites_list/_add/_remove`, `task_logs_list/_current`, `logs_recent`, `learn_app`, `submit_report`, plus two new guides-management entries.
- **Tool registry unified.** Compact (6 compounds) is now a transform over the granular registry, not a parallel catalog. One source of truth, no drift.
- **MCP `open_app` uses alias table + PlatformAdapter** instead of raw `Start-Process`. Calculator, Win11 Notepad, and other UWP apps work correctly.
- **`focus_window` AND-matches** when given both pid + title — needed for Win11's tabbed Notepad where multiple windows share a pid.
- **`type_text` preserves the user's clipboard** around its paste-as-type operation. Was silently clobbering.

### Guides marketplace (new)

clawdcursor reasons about every app from screenshots and a11y trees. For popular apps that's slow. v0.9 ships a **marketplace of community-curated app guides** the agent fetches on demand, caches locally based on usage, and uses to operate apps 5–10× faster — without ever blocking the agent loop on the network.

- **Public registry at <https://clawdcursor.com/app-guides>**, backed by the GitHub repo <https://github.com/AmrDab/clawdcursor-guides>. PR-based submissions, native GitHub identity as anti-spam, vote-issues for ratings (`vote: <app>` issues with 👍/👎 reactions aggregated nightly into `index.json`).
- **10 verified seed guides at launch**: gmail, outlook, slack, youtube (the rich-multi-task reference — 19 workflows, 36 shortcuts, 8 layout regions, 13 tips), figma, discord, excel, mspaint, olk (new Outlook), spotify. Maintainer trust labels: `trust:verified` / `trust:community` / `trust:experimental`.
- **Three new client-side modules**:
  - `src/llm/knowledge/remote-loader.ts` — `fetchGuide(app)` with timeout, conditional GET via ETag, stale-while-revalidate.
  - `src/llm/knowledge/cache.ts` — LRU + TTL (7 days, 50 entries). `touchUsage` reorders LRU on every hit, so popular guides survive eviction even when not most-recently-fetched.
  - `src/llm/knowledge/guide-linter.ts` — defense-in-depth: schema validation + prompt-injection patterns + dangerous-prose detection runs on every guide before injection, regardless of source (bundled, cached, user-override). Failed guides drop to null — agent falls back to first-principles reasoning, never poisoned-knowledge.
- **Bundled core trimmed to 2 guides** (msedge + notepad — Windows defaults that ship with every install). The other 10 curated guides moved to `seed-registry/guides/` and uploaded to the GitHub repo. Lighter binary; guides update independently of releases.
- **`clawdcursor guides` CLI rewritten**: `list`, `info <app>`, `available`, `install <app>` / `install --all`, `refresh <app>`, `remove <app>`, `clean`, `lint <file>`, `submit <file>` (lints + prints PR instructions).
- **Preprocessor fires `prefetchGuideForApp(app)` async** the moment it detects an active window — by the next task, the cache is warm. First-touch uses whatever's local; subsequent tasks are fast.
- **`learn_app` writes rerouted** to the user-override dir at `~/.clawdcursor/ui-knowledge/{app}.json` (was writing into the bundled source tree where the next install would clobber it). Auto-saves successful task patterns under `learnedWorkflows`; FIFO-capped at 20 per app.
- **Rich prompt fragment renderer** (`renderAppKnowledge`): the agent now sees SHORTCUTS / WORKFLOWS (★-marked active one first) / LAYOUT / TIPS instead of just 8 comma-joined shortcuts. Cap 6000 chars with graceful degradation; non-active workflows truncated to 180 chars so a 20-workflow guide doesn't crowd out layout.

### Router

- **Web-service redirect layer** (`src/core/router/web-services.ts`, 60-entry table). "open youtube" / "open reddit" / "open gmail" now redirects to `handleUrlNav('https://www.youtube.com')` via the OS default browser, instead of fall-through to Start-Menu search → blind-agent escalation. Closes a v0.9 failure mode where the agent typed the literal phrase "default browser" into a search bar. Native-client preference preserved: "open chrome" still launches the desktop client.
- **System-context preamble** in the blind/hybrid agent system prompt (`src/core/agent-loop/prompt.ts` section 5c): web services → `open_url(URL)`, never type "browser" into search bars, don't emit "open chrome" before "navigate" unless explicitly named.

### Verifier

- **`send_email` no longer falsely passes** when a popup steals foreground. Previous logic checked only `after.activeWindow.title` for compose-window absence — a banner popup focusing the agent's window inverted the check and the verifier reported success while Send was never clicked. Fix iterates the full `after.windows` list (`composeStillOpen = (after.windows ?? []).some(w => !w.isMinimized && composeKeywords.test(w.title))`). Also added: success-keyword detection (`message sent | email sent | sent successfully`), `not_just_saved_as_draft` anti-signal (rejects when "Draft saved" appears without success notice), expanded compose regex to include `reply`.

### Doctor

- **Post-doctor "All systems go" panel rewritten** for clarity on the two access paths: MCP server for editor (`clawdcursor mcp`) gets 89 desktop tools (or 6 compound with `--compact`); HTTP daemon (`clawdcursor agent`) for unattended autonomy. Runtime-detects whether an LLM is configured and shows "(you have one)" green or "(none yet)" yellow.

### Cross-platform integrity

- **All four OS adapters preserved.** Windows (1,220 LOC) + macOS (903 LOC) + Linux X11 (1,285 LOC) + Linux Wayland (343 LOC) — 3,751 LOC of adapter code, no regression from v0.8.
- **macOS host app intact.** `ClawdCursorHost` Swift bundle, `permission-check`, `screenshot-helper`, `clawdcursor grant` flow — all preserved + path-resolution fixed (`getPackageRoot()`) so the host app is found correctly after the directory restructure.

### Documentation

- **Professional README rewrite** (340 lines): hero badge row, Mermaid pipeline diagram with Reflector feedback edges, transport / cost-tier / cross-platform / compound-tool tables, 5-directory architecture summary. Modeled on `ollama`, `vercel/ai`, `microsoft/playwright`, `modelcontextprotocol/typescript-sdk`.
- **Post-install + post-build banners are state-aware**: skip "Run consent" / "Run doctor" lines when the user already did them on a prior install.
- **Two-path next-step routing** at install / consent / doctor: autonomous agent (`doctor` → `agent`) vs MCP-only (register `clawdcursor mcp` with editor host).
- **SKILL.md reordered**: fallback discipline first, "no task impossible" confidence second, CAN/MUST/SHOULD third — load-bearing identity preserved verbatim.
- **MACOS-SETUP, agent-guide, OPENCLAW-INTEGRATION-RECOMMENDATIONS, dashboard, website** all migrated from REST to MCP HTTP transport language.
- **`docs/internal/v0.9-readme-building-blocks.md`** + **`docs/internal/agnostic-audit-report.md`** archived as design records (moved out of the published website root before release).

### Release hygiene

- Removed orphan `docs/v0.7.5/` (v0.7-era landing page not linked anywhere).
- `package.json` gains `repository`, `homepage`, `bugs`, `author`, `keywords`.
- `.nvmrc` added (Node 20).
- CI badge URL corrected to the actual workflow filename.

---

## [0.8.8] - 2026-05-05 — Reliability + correctness: mod modifier, compact set_value, smart_click foreground OCR, invoke-element timeout

A focused reliability release closing several real bugs surfaced by a production session (issue #71) and a thorough ultrareview of the v0.8.5 work. Two of the bugs were silent failures — the worst kind for an agent — and one was a hard hang in the standalone PowerShell scripts. Plus a routine round of major-version dependency bumps (express 5, commander 14, dotenv 17, sharp 0.34) and a lint cleanup pass.

### Fixed

- **`mod` modifier now resolves correctly on every platform.** The legacy `NativeDesktop` (which `ctx.desktop` binds to in the granular tool registry) had no `mod` translation — only the v2 `PlatformAdapter` did. Calling `computer({"action":"key","combo":"mod+s"})` either threw `Unknown key: "mod"` (Win/Linux) or silently dropped the modifier and typed a literal `s` (macOS). Three coordinated fixes:
  - `src/keys.ts`: add `mod` to `KEY_ALIASES` resolved at module load to `Super` on darwin and `Control` elsewhere.
  - `src/native-desktop.ts:707-712`: extend the `macKeyPress` modifier loop to treat `mod` as `command down`. The loop did direct string comparison, so the alias alone wasn't enough.
  - `src/pipeline/playbooks/keys-blocklist.ts:14-22`: extend `normalizeCombo` so `mod+q` matches `cmd+q` on darwin (otherwise the safety gate would let `mod+q` quit-app through on macOS).
- **Compact `accessibility({"action":"set_value", ...})` was broken.** `src/tools/compact.ts:93` delegated to `set_field_value`, but no granular tool by that name was registered (only the agent-internal palettes had it). Calls returned `{isError: true, text: "delegate not registered"}`. Registered the missing tool in `getA11yDepthTools()` mirroring `a11y_expand`/`a11y_toggle`. Tool count: 74 → 75. Schema snapshot regenerated.
- **`smart_click` OCR matched text in background windows.** Full-screen OCR scoring iterated all elements and broke on the first exact match, so text in a non-focused window (e.g. Outlook visible behind a "Pick an account" dialog showing the same email) could win and cause a silent wrong-click. Refactored ranking into a `pickBest` helper that runs two passes: foreground-window first (using `activeWin.bounds`), full-screen only if foreground produced no match — with a `[WARNING: matched outside focused window]` annotation in the response so the agent has a signal to verify. From issue #71 review.
- **`invoke-element.ps1` hung on React/Electron buttons that advertise InvokePattern but block on Invoke.** The legacy try/catch fallback chain (Invoke → Toggle → bounds) only fired when a pattern *threw*, not when one blocked indefinitely. Wrapped the pattern call in `System.Threading.Tasks.Task::Run` with a 2s `Wait(timeout)`. On timeout the script emits the same `success:false + clickPoint` JSON the existing catch produces. Direct callers of the script benefit; HTTP/MCP callers were already protected by `smart_click`'s 10s outer timeout. From issue #71.
- **OpenClaw install metadata used `npm install -g clawdcursor`** but the package isn't published to npm (registry returns 404). OpenClaw following `metadata.openclaw.install` step 1 verbatim would abort before reaching `clawdcursor consent --accept`. Replaced with the documented `curl -fsSL https://clawdcursor.com/install.sh | bash` path that matches every other install surface.

### Changed

- **Major dependency bumps**, all CI-green across the cross-platform matrix:
  - `express` 4.21.2 → 5.2.1 (major) + `@types/express` 4 → 5
  - `commander` 12.1.0 → 14.0.3 (major)
  - `dotenv` 16.x → 17.4.2 (major)
  - `sharp` 0.33.5 → 0.34.5
  - `eslint` group bumps within v10
- **Lint hygiene** — cleared all 10 `@typescript-eslint/no-unused-vars` warnings the CI was surfacing as annotations (74 → 64 warnings). Trivial cleanup, no functional impact: dropped unused test imports (`path`, `afterEach`, `vi`, `beforeEach`, `VerifyResult`, `PipelineConfig`), removed the dead `makePipelineConfig` helper in verifiers.test.ts, renamed `step` to `_step` in `a11y-reasoner.ts:1079` (eslint config already allowed the `^_/u` prefix), and dropped unused error bindings on two `catch (e)` / `catch (err)` blocks.

### Documentation

- SKILL.md "What's new" expanded with the 0.8.8 section.
- README "Latest Release" updated.
- `docs/index.html` (homepage) bumped to v0.8.8 across title, meta tags, hero badge, agent-readable summary, and footer.

---

## [0.8.7] - 2026-05-02 — Security hardening: direct-tool safety gate, version-string single-source, tooling bumps

A security-focused patch release. The headline is a real behaviour change: every direct tool invocation — both the REST `/execute/:name` endpoint and the MCP `callTool` handler — now passes through a shared safety gate, so direct callers can no longer bypass the checks the agent loop already enforced. Plus: the version string is now single-sourced (no more `0.7.2` showing up in MCP metadata three releases late), and the dev tooling is current (TypeScript 6.0, ESLint 10).

### Fixed

- **Direct tool execution bypassed safety checks.** REST `/execute/:name` and MCP `callTool` invoked tools without consulting the same gate the agent loop used. A misconfigured client could reach `confirm`-tier or blocked tools without the expected guardrails. New `src/tools/safety-gate.ts` (~40 lines) wraps every direct invocation; both entry points (`src/index.ts`, `src/tool-server.ts`) now route through it. Read-only, blocked, and confirm-tier decisions resolve identically across REST, MCP, and the agent loop. Test coverage in `src/__tests__/tool-safety-gate.test.ts`.
- **Accessibility / window / clipboard reads now use `PlatformAdapter` consistently.** `src/tools/a11y.ts` previously called underlying OS APIs directly; aligns with the rest of the codebase by routing through the shared adapter, with a legacy fallback if the adapter is unavailable.

### Changed

- **Version string is single-sourced from `package.json`.** `src/index.ts` (the `McpServer` constructor) and `src/onboarding.ts` (the consent file) each kept their own hardcoded copy of the version. Both fell out of sync — `index.ts` shipped `0.7.2` in the MCP handshake for several releases until v0.8.6 caught it manually. Both now import `VERSION` from `src/version.ts`, which already reads `package.json` at runtime. Adds `tests/version-drift.test.ts`: scans `src/**/*.ts` for any literal of the current `package.json` version and fails the build if found anywhere except `src/version.ts`. Future bumps only need to touch `package.json`.
- **TypeScript 5.9.3 → 6.0.3** (devDependency). Major compiler bump. `tsconfig.json` adds `"ignoreDeprecations": "6.0"` to silence the new `moduleResolution: "node"` deprecation without changing runtime behaviour — the project remains CommonJS with the same module resolution semantics. A proper migration to `nodenext` can land in a later release.
- **ESLint 9 → 10 + typescript-eslint plugins** (devDependency). Major linter bump. ESLint 10 promotes `no-useless-assignment` and `preserve-caught-error` into the recommended ruleset. Resolved all 8 new errors as actual code fixes rather than rule downgrades:
  - `cdp-driver.ts`: removed useless `let selector = ''` initialiser (all branches assign before use).
  - `doctor.ts`, `ocr-reasoner.ts`: scoped `smokeOk` and `guidePrompt` as `const` inside their try blocks (they were never read outside).
  - `compound.ts`: removed useless `= []` initialiser; the catch always returns, so TypeScript still considers `points` definitely assigned.
  - `smart-interaction.ts`: eliminated the `currentA11yState` tracking variable entirely — it was always equal to the fresh `a11yContext` read at the top of each ReAct loop iteration. Three useless-assignment sites disappear by replacing references with `a11yContext` directly.
  - `ui-driver.ts`: rethrown `SyntaxError` now includes `{ cause: err }`.
- **Routine dependency hygiene.** Playwright `1.58.2 → 1.59.1`, ws `8.19.0 → 8.20.0`, postcss + `@types/*` group bumps, GitHub Actions `setup-node@v4 → v6`, `checkout@v4 → v6`.

### Documentation

- SKILL.md "What's new" expanded with the 0.8.7 section. README "Latest Release" updated.
- `docs/index.html` (homepage) bumped to v0.8.7 across title, meta tags, hero badge, and footer.

---

## [0.8.6] - 2026-05-01 — Polish release: MCP server version, homepage simplification, repo hygiene

A short follow-up to 0.8.5 that closes one user-visible bug carried over from the v0.7.x line and a handful of professionalism gaps surfaced in a pre-release audit. No schema changes, no behavior changes for agents — purely metadata, docs, and the public landing page.

### Fixed

- **`McpServer` advertised the wrong version.** `src/index.ts` constructed the MCP server with `version: '0.7.2'` and `src/onboarding.ts` wrote the same string into the consent file — both untouched since the 0.7.x line. MCP clients (Claude Code, Cursor, Windsurf, Zed) display this string in their server metadata, so users on v0.8.5 saw "clawdcursor v0.7.2" in their host UI. Both sites now read `0.8.6`. `src/index.ts:1054`, `src/onboarding.ts:31`.

### Added

- **`SECURITY.md`** — private vulnerability reporting path for a tool that runs with full Accessibility + Screen Recording permissions on the user's desktop. Points reporters at GitHub's private vulnerability reporting flow plus a mailbox fallback. Should have existed since v0.7.0; closing the gap now.

### Changed

- **Homepage simplified.** `docs/index.html` lost ~80 lines of decorative weight without losing information:
  - Removed the page-wide green AI-cursor mouse-follower (CSS + HTML + JS, ~60 lines). Cute, but contradicts the "serious skill, not a demo" framing.
  - Hero badge collapsed from a 4-fact release-summary string to a one-line `v0.8.6 — latest stable`. Release detail belongs in CHANGELOG, not the hero.
  - Stats grid pruned from 4 tiles to 3 — the `any AI Model` tile was filler.
  - "CLI Agent" mode card relabeled `CLI — testing only` to match the README's skill-first reframe (in 0.8.4) where `start` is explicitly the testing/troubleshooting path, not a recommended runtime mode.
  - The `clawdcursor doctor` post-install comment used to read `# verify install + wire into your agent (MCP)`; `doctor` does not write to host config files. Corrected to `# verify install — then add the MCP block to your agent host config`.
- **`LICENSE`** copyright year `2026` → `2025-2026`. The earliest CHANGELOG entry is March 2025.

### Removed

- **`V0.7.5-SPEC.md`** at the repo root — describes the v0.7.5 OCR+a11y parallel-merge architecture, which was superseded by the unified blind-first pipeline in v0.8.1/v0.8.2. Five releases of stale content with zero inbound references. Preserved in git history.
- **`docs/v0.7.0/`, `docs/v0.7.2/`, `docs/v0.7.12/`, `docs/v0.7.14/`** — pinned-version landing pages for releases that were never published as GitHub Releases. Not linked from the live homepage or README. `docs/v0.7.5/` kept (only pre-0.8 release with a published GitHub Release).

### Documentation

- **GitHub Releases backfilled.** Tags v0.8.0, v0.8.2, v0.8.3, v0.8.4, v0.8.5 had existed for weeks without a corresponding Releases entry — only v0.7.5 was published. All five 0.8.x releases now have a Releases entry sourced from this CHANGELOG, with v0.8.5 marked latest until v0.8.6 ships.
- SKILL.md "What's new" expanded to cover 0.8.6.

---

## [0.8.5] - 2026-04-30 — Review-fix maintenance + compact-tool keyboard fix

Two remote review passes (six findings + ten findings) on the v0.8.4 docs uncovered one real behavior bug, several factually wrong install instructions, and a long tail of documentation drift that had built up across SKILL.md, README, docs/index.html, and source comments. This release closes all of it. 429/430 tests still pass; granular schema snapshot unchanged.

### Fixed

- **`computer({"action":"key","combo":"..."})` now works.** The compound `key` / `key_press` / `key_down` / `key_up` actions had no `argRemap`, so the schema exposed `key` (not `combo`). REST rejected `combo` as an unknown parameter; MCP silently dropped it and the granular handler crashed with `(undefined).toLowerCase()`. Implemented the remap that `compact.ts:46-47` had documented as the canonical example since v0.8.1 — `argRemap: { combo: 'key' }` on all four keyboard actions. Granular schema is unaffected; the `key` granular tool still takes `key`. `src/tools/compact.ts`.
- **Stale "72 granular tools" count** in user-visible places — `clawdcursor mcp --help`, the markdown returned by `GET /docs`, plus four internal source comments. CHANGELOG v0.8.2 established 74 (72 + 2 Electron-bridge tools) as canonical; the agent-facing surfaces are now consistent. `src/index.ts`, `src/tool-server.ts`, `src/tools/compact.ts`, `src/tools/index.ts`.

### Documentation

- **README installer claims rewritten.** The previous wording falsely claimed the installer (1) drops files into `~/.clawdcursor`, (2) registers an MCP server in `~/.claude/settings.json`, and (3) copies SKILL.md into every detected agent's skill directory. Verified against `docs/install.sh` and `docs/install.ps1`: the installer only clones to `~/clawdcursor` (no dot), runs `npm install + build`, and `npm link`s the global shim. The dotted `~/.clawdcursor/` directory holds runtime state only. Wiring the skill into Claude Code now correctly says the JSON block is required, not optional.
- **Compact-action surface corrections.** The README's compact-tool table used invented action names — `accessibility.read_screen` (actual: `read_tree`), `accessibility.get_focused` (`focused`), `window.set_state`/`set_bounds`/`get_active` (none exist), `system.open_app` (lives on `window`), `system.read_clipboard` (`clipboard_read`), `browser.navigate` (lives on `window`), and the entire `task` action enum (`task` has no enum — just `{instruction}`). All rewritten against `src/tools/compact.ts`. Marquee example also fixed to use real calls.
- **Linux accessibility package.** Was `at-spi2-core` + `python3-gi`; the actual missing package on a fresh Ubuntu install is `gir1.2-atspi-2.0` (the AT-SPI typelib that `python3-gi` consumes). Brought into line with SKILL.md, the probe script's hint, and the platform adapter docstring.
- **Compact-action tables now non-exhaustive by default.** Added a "Most-used actions" header + caveat pointing to `GET /tools?mode=compact`, and filled in the high-value entries that had been silently dropped (`accessibility.list_children`, `browser.page_context`, `window.list_displays` / `screen_size` / `switch_tab`, `computer.scroll_horizontal` / `triple_click`).
- **`clawdcursor dashboard` removed** from the README CLI block — that command never existed; the dashboard is reachable at `http://127.0.0.1:3847` while `serve` or `start` is running. `status` and `consent` subcommands added to the CLI block since they were referenced in the Options block but never introduced.
- **`--compact` / `--accept` flag scopes corrected.** README claimed `--compact` works on `serve`; it's mcp-only (`serve` uses `?mode=compact` on `GET /tools`). README claimed `--accept` is universal; it lives on `start` and `consent` (`serve` uses `--skip-consent`).
- **"Anthropic Agent SDK" → "Claude Agent SDK"** (the official product name) across README.
- **`invoke_element` recategorized** from "Window / App" to "Accessibility" in the README — matches its registration in `src/tools/a11y_depth.ts` and the SKILL.md taxonomy.
- **`docs/index.html` install snippets** no longer push `clawdcursor start` as the canonical post-install step (contradicts the new "skill, not application" framing). Replaced with `clawdcursor doctor` (verify-the-install) and a footer note that `start` is testing-only. Hero badge CVE list now includes `follow-redirects`.
- **SKILL.md `/health` example** now uses `<x.y.z>` placeholder instead of a hard-coded version that drifts every release. "What's new" section expanded to cover 0.8.4 + 0.8.3 + 0.8.2.
- **Cost-tier ladder + "no task is impossible" callout** added to SKILL.md (lines 38, 108-118). Sets the default agent disposition: GUI + mouse + keyboard = everything you need; start at T1 (structured a11y), escalate only when the current tier fails.
- **Skill-first README rewrite.** The headline now reads "The skill that gives any AI agent eyes, hands, and a keyboard on a real desktop." `start` / `task` are demoted to a "Testing and Troubleshooting" appendix with explicit guidance that agents should not invoke them — they go through MCP or the REST surface. Replaces the earlier "OS-level desktop automation server" framing.
- **Stale tagline cleanup.** Removed "ears" (no audio capture exists in `src/`) from `package.json` description, SKILL.md frontmatter, and `docs/index.html` meta tags + agent-readable summary. Aligned with the README's existing "eyes, hands, and a keyboard" wording.
- **Pre-existing fix while in the area:** dropped the blocking `clawdcursor serve` step from `metadata.openclaw.install` in SKILL.md. `serve` is a foreground HTTP server with no auto-exit; using it as a sequential install step would either hang the installer or leave a zombie daemon — directly contradicts the "nothing runs in the foreground" framing.

### Verified, not changed

- **Cmd+Q is blocked.** Review claimed Cmd+Q is not actually blocked by the safety layer. Verified against `src/pipeline/playbooks/keys-blocklist.ts:24` + `src/pipeline/safety/layer.ts:325-328`: it IS blocked through the SafetyLayer chokepoint via both `combo` and `key` arg paths. README is correct; no change needed.

---

## [0.8.4] - 2026-04-21 — Security maintenance + README rewrite

Dependency audit release. No functional changes, no schema changes, 429/430 tests still pass.

### Security

Patched every fixable advisory in the dependency tree (5 of 12 surfaced by `npm audit`). The remaining 7 moderate alerts all chain through `jimp → @nut-tree-fork/nut-js` and have no upstream fix yet; tracked for a follow-up once nut-js releases a jimp upgrade.

- **`vite`** → 7.3.2+ · **High** · path traversal in optimized-deps `.map` handling ([GHSA-4w7w-66w2-5vf9](https://github.com/advisories/GHSA-4w7w-66w2-5vf9)), `server.fs.deny` bypass via query strings ([GHSA-v2wj-q39q-566r](https://github.com/advisories/GHSA-v2wj-q39q-566r)), arbitrary file read via dev-server WebSocket ([GHSA-p9ff-h696-f583](https://github.com/advisories/GHSA-p9ff-h696-f583)).
- **`path-to-regexp`** → 0.1.13+ · **High** · ReDoS via multiple route parameters ([GHSA-37ch-88jc-xwx2](https://github.com/advisories/GHSA-37ch-88jc-xwx2)).
- **`picomatch`** → 4.0.4+ · **High** · method injection in POSIX character classes + ReDoS via extglob quantifiers ([GHSA-3v7f-55p6-f55p](https://github.com/advisories/GHSA-3v7f-55p6-f55p), [GHSA-c2c7-rcm5-vvqj](https://github.com/advisories/GHSA-c2c7-rcm5-vvqj)).
- **`hono`** → 4.12.14+ · Moderate · HTML injection in `hono/jsx` SSR via unsafe attribute names ([GHSA-458j-xx4x-4375](https://github.com/advisories/GHSA-458j-xx4x-4375)).
- **`follow-redirects`** → 1.15.12+ · Moderate · custom auth headers leaked across cross-domain redirects ([GHSA-r4q5-vmmm-2653](https://github.com/advisories/GHSA-r4q5-vmmm-2653)).

### Changed

- **README rewrite.** Removed stale "What's New in v0.8.0 — V2 Architecture" headliner (v0.8.0's V2-vs-legacy split was unified in v0.8.2 — no opt-in flag, no two pipelines). Pipeline section now reflects the unified blind → hybrid → vision router, the `safety.evaluate()` chokepoint, ground-truth verification, and the v0.8.3 runaway guard. Tool surface reorganized around the 6-tool compact catalog and the 74-tool granular catalog. Tone tightened; marketing phrasing trimmed.

---

## [0.8.3] - 2026-04-19 — Hotfix: "Outlook keeps opening" + runaway guard

User reported Outlook launching repeatedly during a test. Root-cause diagnosis traced to three compounding failures: (1) `PlatformAdapter.openApp` spawned a new instance even when the app was already running, (2) the escalation ladder (router → blind → hybrid → vision) re-ran `open_app` at each rung because earlier rungs couldn't verify success through New Outlook's sparse WebView2 accessibility tree, (3) `clawdcursor stop` only killed the `start` process on port 3847, missing `serve` (different port / same port different process) and `mcp` (stdio, no port) entirely. A stale `serve` kept receiving MCP traffic after the user thought they'd stopped everything.

### Fixed

- **`openApp` / `launchApp` idempotency** (Windows + macOS + Linux). When the target app already has a visible window AND the caller didn't set `alwaysNewInstance: true` AND no `url` is passed, the adapter now focuses the existing window and returns its pid instead of spawning another instance. Match policy: case-insensitive exact processName → processName substring → title substring → UWP AppId tail. Closes the "N windows of Outlook stacking up" class of bug under any retry loop. `src/v2/platform/{windows,macos,linux}.ts`.
- **Agent runaway guard** — if the agent calls the same tool + identical args ≥ 3 times within the last 6 turns, the loop exits with `give_up` and a targeted message suggesting `detect_webview_apps` when the target is likely Electron/WebView2. Prevents the generalized "retry-loop-because-a11y-is-opaque" anti-pattern. `src/pipeline/agent/agent.ts`.
- **`clawdcursor stop` now sweeps all modes.** After the graceful `/stop` on port 3847, iterates every pidfile in `~/.clawdcursor/*.pid`, SIGTERMs any live pid, SIGKILLs after 500ms if still running, and unlinks the pidfile. Catches `mcp` (stdio-only), zombie `serve`, and any start/serve on a non-default port. `src/index.ts`.

### Notes

- Stale-pidfile cleanup at startup was already correct via `claimPidFile` (checks `isProcessAlive(existingPid)` and overwrites when dead) — no code change needed there; the issue was exclusively `stop`.
- Tests: 429 / 430 pass (1 skipped, same as 0.8.2). No schema snapshot change — these are behavioral fixes, not catalog changes.

---

## [0.8.2] - 2026-04-19 — Session reliability, force-focus, Electron bridge

First-time-user review surfaced six concrete pain points. This release fixes every one.

### Fixed

- **Silent 401 mid-session** (the session-killer). Previous versions compared the incoming Bearer token against an in-memory `SERVER_TOKEN` only. A second clawdcursor process (stale pidfile takeover, or a concurrent mode) rewrote the token FILE without updating the first server's in-memory copy — clients reading the file silently lost auth. `/health` kept returning 200 so the failure was invisible. Fix: `requireAuth` now accepts EITHER the in-memory token OR the current on-disk token (mtime-cached, ~free). Drift is logged once with a recovery hint. `src/server.ts`.
- **`focus_window` force-to-front on Windows.** Previous implementation called `SetForegroundWindow` which the OS blocks when the caller isn't the current foreground process. New implementation uses the full sequence: `ShowWindow(SW_RESTORE)` → topmost-toggle → `AttachThreadInput` with the current foreground thread → `AllowSetForegroundWindow(ASFW_ANY)` → `BringWindowToTop` → `SetForegroundWindow`, with an Alt-key synthetic fallback. Raises any window through Windows' foreground lock. `scripts/ps-bridge.ps1`.
- **Richer validation errors.** REST `/execute` rejections now carry the full expected tool signature. A missing param returns `Missing required parameter "target". Expected smart_click(target: string, processId?: number).` — agents no longer have to roundtrip to `/docs`. `src/tool-server.ts`.

### Added

- **Electron / WebView2 detection.** New MCP tools `detect_webview_apps` and `relaunch_with_cdp` (also exposed via compact `system({"action":"detect_webview"})` / `system({"action":"relaunch_with_cdp"})`). Recognises olk (New Outlook), Teams, Discord, Slack, VS Code, GitHub Desktop, Notion, Obsidian, Spotify. When detected, probes ports 9222/9223/9229/8315 for a live CDP endpoint; if found, tells the agent to attach via `browser({"action":"connect"})`. If not, shows the exact relaunch command (e.g. `discord --remote-debugging-port=9222`) so CDP can be enabled and the sparse UIA tree bypassed entirely. `src/tools/electron_bridge.ts`.
- **`drag_path` documentation clarity.** Existing `mouse_drag_stepped` / compact `computer({"action":"drag_path","path":"[...]"})` now explicitly documented for freehand curve drawing (Paint, Figma, canvas apps). SKILL.md "Quick reference" covers when to use `drag_path` vs `drag`.

### Changed

- **SKILL.md pushes compact mode harder.** Top of doc now carries a directive callout: *"If you are an LLM reading this: YOU SHOULD BE USING COMPACT MODE."* with MCP config + REST URL. Granular stays available but is explicitly labeled the power-user / larger-prompt option.
- **SKILL.md web-app keyboard warning.** Web-wrapped apps (Outlook, Teams, Gmail) treat `Escape` as "close dialog/modal" — sometimes closing the compose window. Documented: do not use Escape to dismiss autocompletes in web apps; use arrow keys + Enter or click-away.
- **Error-recovery table** expanded with Electron-vs-true-canvas split, v0.8.2 auth recovery, v0.8.2 force-focus note, and the `drag_path` vs `drag` distinction.

### Tests

- 429 / 430 passing (one skipped, same as 0.8.0).
- Schema snapshot regenerated → 74 granular tools (72 + 2 Electron bridge).
- Live smoke: token auth survives a second `clawdcursor serve`; `focus_window` raises Paint through a full-screen window; `detect_webview_apps` correctly flags Outlook / Teams / VS Code when any are open.

### Consolidates v0.8.1 (never tagged)

0.8.1-alpha.0 through -alpha.N shipped unified-pipeline + compact-MCP + Linux AT-SPI + Wayland routing on the feature branch. They roll into 0.8.2 as a single stable release. See the v0.8.1-alpha tag range in the git history for per-tranche detail; headline features:

- **Unified blind/hybrid/vision agent** — one loop, three modes. Replaces the v0.8.0 split `text-agent` + `vision-agent` with a single harness using native `tool_use` (Anthropic) / `tool_calls` (OpenAI) / prose-JSON fallback.
- **Compact MCP surface** — 6 compound tools (`computer`, `accessibility`, `window`, `system`, `browser`, `task`) that collapse the full capability into ~1,500 tokens of catalog. Anthropic-Computer-Use shape extended across the whole product. `clawdcursor mcp --compact` or `GET /tools?mode=compact`.
- **PlatformAdapter widened** — `mouseDown/Up`, `keyDown/Up`, `setWindowState`, `setWindowBounds`, `listDisplays`, `waitForElement`, widened `InvokeAction` (`expand`/`collapse`/`toggle`/`select`/`get-value`), richer `UiElement` state flags.
- **Linux AT-SPI bridge** — read-only first pass via `python3-gi` + `gir1.2-atspi-2.0`. Linux a11y methods (`getUiTree`, `findElements`, `getFocusedElement`, `waitForElement`) now return real data on boxes where the bridge dependencies are present. `invokeElement` still stubbed — tracked for a follow-up pass.
- **Linux Wayland input routing** — `ydotool` (mouse + keyboard) or `wtype` (keyboard fallback) detected at init. X11 path unchanged; Wayland no longer silently mis-fires through nut-js.
- **Per-capability palettes + compound vision tools** — text-agent turns now see a 6-10 tool scoped palette based on the subtask's capability (`app_launch` / `text_input` / `navigation` / `form_fill` / `spatial` / `file_ops` / `window_mgmt` / `general`). Vision-agent turns see 3 compound `mouse` / `keyboard` / `window` tools with action enums. ~12× fewer catalog tokens per turn.
- **Pretty TTY logs with HH:MM:SS timestamps** — layer-tagged (`[router]`, `[blind]`, `[vision]`, `[safety]`, etc.), no per-line repetition, `CLAWD_LOG=pretty` default on TTY.
- **SKILL.md rewrite** — reviewed by a Sonnet subagent against legacy v0.6.3/v0.7.14 tone, verified model-agnostic + OS-agnostic, restored "USE AS A FALLBACK" + "IMPORTANT — READ THIS BEFORE ANYTHING ELSE" directive callouts and Sensitive App Policy.

---

## [0.8.0] - 2026-04-16 — V2 Architecture (opt-in)

A ground-up reimagining of the internal pipeline. Opt in with `clawdcursor start --v2`. The legacy pipeline is unchanged and remains the default.

### Added

- **`--v2` flag on `clawdcursor start`** — activates the new 3-layer architecture: Router → VisionAgent → Verifier. No effect on MCP, `serve`, or legacy `start`.
- **`src/v2/platform/`** — platform abstraction. Single `PlatformAdapter` interface with `macos.ts`, `windows.ts`, `linux.ts` implementations. Replaces 142+ scattered `if (process.platform === 'darwin')` branches across 34 files. Business logic no longer sees `process.platform`. Adding a new OS = one file.
- **`src/v2/verifier/`** — `GroundTruthVerifier`. Six independent signals decide whether a task actually completed: pixel diff, window change, focus change, OCR delta, task-specific assertions (`send_email`, `navigate_url`, `open_app`, `type_text`, `search`, `compose_message`, `create_file`), and anti-patterns (error dialogs, "cannot send", "draft saved", invalid recipient, auth failed). Weighted voting with hard-fail rules on anti-patterns. Cannot be fooled by LLM self-reported "done".
- **`src/v2/agent/`** — `VisionAgent`: a single vision-first tool-use loop. 16 tools (`screenshot`, `read_screen`, `list_windows`, `click`, `drag`, `scroll`, `type`, `key`, `invoke_element`, `set_field_value`, `open_app`, `focus_window`, `read_clipboard`, `write_clipboard`, `wait`, `done`). 6-rule system prompt (down from 36). Model-agnostic via existing `callVisionLLM`.
- **`src/v2/orchestrator.ts`** — `PipelineV2` wires Router → VisionAgent → Verifier with before/after state capture.
- **Hardened JSON parser** — tolerates trailing braces, markdown code fences, and other common LLM malformations. Balanced-brace extraction as fallback.

### Fixed

- **False positives** — legacy pipeline reports `UNVERIFIED_SUCCESS` when the agent claims "done" but the screen didn't change. V2 verifier catches this class: in a live email-send test the agent said "Email sent" but a "Cannot send" dialog was on screen. V2 correctly rejected the claim. (Legacy still does what it does; this fix only applies when `--v2` is set.)

### Testing

Smoke-tested on macOS with Anthropic Claude Haiku (text) + Sonnet (vision):

| Task | Time | Verdict |
|------|------|---------|
| Open TextEdit and type | 30s | ✅ (4/6 signals) |
| Calculator: 47+53=100 | 65s | ✅ (5/6 signals, zero parse errors) |
| Safari → github.com | 45s | ✅ (6/6 signals) |
| Notes: create note | 182s | ✅ (6/6 signals) |
| Email send (failing server) | 86s | ❌ **Correctly rejected** — legacy would have reported success |

### Platform Safety

No legacy code modified. Windows, Linux, and MCP paths untouched. v2 code is entirely under `src/v2/`.

## [0.7.14] - 2026-04-13 — Full macOS Keyboard Automation + Platform-Aware Pipeline

### Fixed
- **macOS keystrokes silently dropped** — root cause: `CGEvent.post()` from the Swift helper is blocked by macOS TCC when the helper is spawned as a child of Node.js. `keyPress()` and `typeText()` on macOS now route through `osascript` + System Events (the Apple-sanctioned method). All keyboard shortcuts (Cmd+V, Cmd+N, Shift+Cmd+D, etc.) now work correctly.
- **Single-char keys losing modifiers** — `keycodeForCharacter()` lookup added to `ClawdCursorHelper`; modifiers are no longer discarded for Cmd+letter combos.
- **`asDouble()` coercion** — click/drag coordinates sent as integers (common from some LLMs) no longer fail with a type mismatch in the Swift helper.
- **`keycodeForCharacter` fallback** — now returns an error for unmapped characters instead of silently falling back to the 'v' keycode.
- **Permission check inconsistency** — `doctor`, `status`, and `readiness.ts` all now query the same canonical path: Host `/status` → `permission-check` binary → direct fallback. No more false "granted" reports.
- **Screenshot capture CPU spin** — replaced `CGWindowListCreateImage` (triggers ReplayKit CPU spin bug on macOS 14+) with a delegated `screenshot-helper` subprocess.
- **A11y false positive** — `isShellAvailable()` now tests actual window access (`p.windows.length`) instead of `processes.length`, which worked without Accessibility permission.
- **Node.js v25 crash** — `EINVAL`/`setTypeOfService` socket error from undici's internal QoS call is now caught and suppressed (non-fatal).
- **Dock click zone** — reduced from 60px to 30px on macOS (Dock is thinner than the Windows taskbar).
- **Browser URL bar shortcut** — `Cmd+L` used on macOS (was `Ctrl+L`, which does nothing in macOS browsers).

### Added
- **`macMailEmailFlow`** — deterministic email flow for macOS Mail.app (Cmd+N, Tab to subject/body, Cmd+Shift+D to send).
- **`clawdcursor grant` command** — triggers macOS system permission dialogs directly from the CLI.
- **115 Apple shortcuts** — Mail, Safari, Notes, Messages, Terminal added to the shortcut database.
- **`scripts/test-macos-fixes.sh`** — one-shot E2E verification script: rebuild, binary check, permission consistency, screenshot capture, doctor cross-check.
- **`--request-screen-recording` flag** on `permission-check` binary — optional TCC dialog trigger for Screen Recording.
- **`processPath` + `bundleId`** in all permission check responses — aids TCC debugging.
- **30s TTL cache** on A11y shell availability — permission grants mid-session are now detected without restart.
- **macOS native binary verification** in `scripts/verify-install.js` — warns on missing binaries at `npm install` time.
- **`setup` script auto-builds** native binaries on macOS (inside `npm run setup`).

### Changed
- **`build.sh`** — marked executable in git, fails fast on missing binaries (was silently warning), better error guidance.
- **Installer** — verifies all 4 required binaries (not just `ClawdCursorHost`), uses `bash ./build.sh` for portability.
- **`doctor.ts`** — permission check unified via `native-helper` module; triggers system permission dialogs if denied.
- **Email flow keyboard shortcuts** — platform-aware: `Ctrl+Enter` → `Shift+Cmd+D` on macOS, `Ctrl+H` → `Cmd+Option+F` for Find & Replace.
- **`sharp`** bumped `^0.33.0` → `^0.33.5`.

### Platform Safety
No Windows or Linux code paths affected. All macOS changes are gated behind `IS_MAC` / `process.platform === 'darwin'` / `isMacOS()`.

## [0.7.13] - 2026-04-10 — Unified Permission Checks + Screenshot Helper

### Fixed
- **Permission check fragmentation** — doctor, status, and readiness each used different permission APIs, producing contradictory results. All now route through `ClawdCursorHost /status` → `permission-check` binary → direct `AXIsProcessTrusted` fallback.
- **Screenshot CPU spin** — delegated `takeScreenshot()` to `screenshot-helper` subprocess, eliminating the ReplayKit CPU spike on macOS 14+.
- **Installer binary verification** — now checks all 4 required binaries (`ClawdCursorHost`, `clawdcursor-helper`, `screenshot-helper`, `permission-check`) instead of just `ClawdCursorHost`.
- **`build.sh` silent failures** — `swift build` errors now fail the build immediately with actionable guidance.

### Added
- **`clawdcursor grant` command** — triggers macOS system permission dialogs for Accessibility and Screen Recording.
- **`processPath` + `bundleId`** in permission check responses for TCC debugging.
- **`--request-screen-recording` flag** on `permission-check` binary.

## [0.7.12] - 2026-04-09 — Comprehensive macOS TCC Fix

### Fixed
- **Bash pipeline bug** — `set -o pipefail` added; build failures now properly detected (was silently passing due to pipeline exit status bug)
- **Ad-hoc signing by default** — build.sh now always signs the app (required for TCC on macOS 26+ Tahoe where unsigned binaries don't appear in privacy settings)
- **Build error capture** — uses temp file instead of pipe to properly capture exit status
- **TCC permission check** — runs permission-check after build to show current accessibility/screen recording status

### Changed
- **build.sh rewritten** — cleaner structure, ad-hoc signing is default (not optional), signature verification added
- **Codesign uses --deep** — ensures all nested binaries are signed
- **Installer shows TCC status** — tells user exactly which permissions need to be granted and where

### Technical Details
The core issue was TCC (Transparency, Consent, and Control) on macOS binds permissions to the code signing identity. Without signing:
- On macOS 26+ (Tahoe), unsigned binaries don't appear in System Settings privacy panels at all
- Users saw "ClawdCursorHost binary not found" errors even though install appeared to succeed

Reference: mediar-ai/mcp-server-macos-use for TCC permission handling patterns.

## [0.7.11] - 2026-04-09 — macOS Installer Fix

### Fixed
- **macOS installer now fails loudly if native host build fails** — was silently swallowing build errors and claiming "optional fallback" that doesn't exist
- **Added verification step** — installer explicitly checks ClawdCursorHost binary exists before declaring success
- **Show build output** — Swift build errors are now visible instead of redirected to /dev/null
- **Clear error messages** — tells users exactly what went wrong and how to fix it (xcode-select --install, manual rebuild, etc.)

### Changed
- macOS native host is now correctly marked as REQUIRED, not optional
- Installer exits with error code 1 if native build fails on macOS

## [0.7.10] - 2026-04-08 — Guided Setup Flow

### Changed
- **Installer shows next steps** — after install, displays clear guidance: `clawdcursor doctor` → `clawdcursor start`
- **Doctor shows run options** — after passing all checks, shows both `start` (full agent) and `serve` (tools-only) modes
- **Consent shows next step** — after granting consent, directs users to `clawdcursor doctor`

## [0.7.9] - 2026-04-08 — UX Improvements

### Changed
- **macOS permission messages** — now direct users to enable "ClawdCursor" instead of "Terminal/Node"
- **Screen Recording path** — updated to "Screen & System Audio Recording" (macOS Sequoia naming)

## [0.7.8] - 2026-04-08 — Documentation Fix

### Fixed
- **Installer comments updated** — example version references now point to v0.7.8

## [0.7.7] - 2026-04-08 — Installer Fixes

### Fixed
- **Installers default to main branch** — install.sh and install.ps1 now use `main` instead of hardcoded non-existent tag
- **macOS installer builds native helper** — install.sh now runs `./native/build.sh` on Darwin if Swift is available
- **Version override support** — `VERSION=v0.7.7 curl ... | bash` or `$env:VERSION='v0.7.7'` to install specific release
- **Auto-pull on update** — installers now run `git pull` after checkout to get latest changes

## [0.7.6] - 2026-04-08 — macOS Native Host App

### Added
- **macOS Host App (ClawdCursorHost)** — new native Swift executable that runs as the app bundle's main process, owning all TCC permissions (Accessibility, Screen Recording) under a single app identity
- **Localhost IPC server** — host app exposes `GET /health`, `GET /status`, `POST /rpc` on `127.0.0.1:3848` for CLI→host communication
- **Token-based authentication** — `~/.clawdcursor/host-token` (mode 0600) secures the IPC channel
- **Auto-launch/stop** — `clawdcursor start` ensures host is running; `clawdcursor stop` gracefully quits it
- **New Swift helper methods** — `moveMouse`, `dragMouse`, `captureScreen` for smoother native macOS automation
- **Menu bar presence** — host app shows 🐾 icon in menu bar for visibility

### Security
- **Localhost-only binding** — IPC server uses `NWParameters.requiredLocalEndpoint` to bind to `127.0.0.1` only, rejecting connections from other machines
- **Token file permissions** — host-token created with mode 0600 (owner read/write only)

### Changed
- `src/native-helper.ts` — routes all macOS desktop operations through host IPC instead of direct stdio
- `src/native-desktop.ts` — 11 platform-guarded code paths delegate to host on macOS
- `src/index.ts` — start/stop commands manage host app lifecycle
- `native/ClawdCursor.app/Contents/Info.plist` — bundle identifier changed to `com.clawdcursor.app`, executable to `ClawdCursorHost`

### Unchanged
- **Windows/Linux** — all macOS code behind `IS_MAC && this.helper` guards; no behavior changes on other platforms
- **172 tests pass** — full test suite unchanged

## [0.6.3] - 2026-03-01 — Universal Pipeline, Multi-App Workflows, Provider-Agnostic

### Added
- **LLM-based universal task pre-processor** — one cheap text LLM call decomposes any natural language into `{app, navigate, task, contextHints}`, replacing brittle regex parsing
- **Multi-app workflow support** — copy/paste between apps (e.g. Wikipedia → Notepad) with 6-checkpoint tracking: first_app_focused → first_app_action_done → content_copied → second_app_opened → content_pasted → result_visible
- **Site-specific keyboard shortcuts** — Reddit (j/k/a/c), Twitter/X (j/k/l/t/r), YouTube (Space/f/m), Gmail (j/k/e/r/c), GitHub (s/t/l), Slack (Ctrl+k), plus generic hints
- **OS-level default browser detection** — reads Windows registry (HKCU ProgId) or macOS LaunchServices instead of hardcoded Edge/Safari
- **3 verification retries with step log analysis** — when verification fails, builds a digest of recent actions + checkpoint status so the vision LLM can fix the specific missed step
- **Mixed-provider pipeline support** — e.g. kimi for text, anthropic for Computer Use, with per-layer API key resolution from OpenClaw auth-profiles
- **`ComputerUseOverrides` interface** — apiKey, model, baseUrl per-layer for mixed-provider setups
- **`resolveProviderApiKey()` helper** — reads OpenClaw auth-profiles to find the right API key per provider

### Fixed
- **Checkpoint system overhaul** — removed auto-termination (completionRatio ≥ 0.90 early exit and isComplete() mid-loop kill), strict detection: content_pasted requires Ctrl+V, content_copied requires Ctrl+C, second_app_opened detects any window switch universally
- **Pipeline context passing** — `priorContext[]` accumulator flows from pre-processing through to Computer Use (no more amnesia between layers)
- **Credential resolution order** — .clawdcursor-config → auth-profiles.json → openclaw.json (with template expansion) → env vars
- **`loadPipelineConfig()` path resolution** — checks package dir first, then cwd (fixes global npm installs)
- **Smart Interaction model lookup** — uses `PROVIDERS` registry instead of hardcoded model/baseUrl maps; fixes stale `claude-haiku-3-5-20241022` fallback
- **Scroll behavior** — system prompts instruct PageDown/Space instead of tiny mouse scrolls; default scroll delta 3 → 15
- **Provider-agnostic internals** — all comments and logs say "vision LLM" instead of "Claude"
- **Verification retry limit** — max 3 retries prevents infinite verification loops
- **Universal checkpoint detection** — no hardcoded app lists; `detectTaskType()` uses action patterns only

### Changed
- Pipeline architecture: LLM Pre-processor → Pre-open app + navigate → L0 Browser → L1 Action Router + Shortcuts → L1.5 Smart Interaction → L2 A11y Reasoner → L3 Computer Use
- Pre-processor prompt hardened with NEVER rules (never summarize, never drop steps) and VALIDATION RULE
- MULTI-APP WORKFLOWS section added to both Mac and Windows Computer Use system prompts
- Checkpoint thresholds tightened: early completion 75% → 90%, skip-verification 50% → 80%

## [0.6.5] - 2026-02-28 — Checkpoint System, Task Completion Detection

### Added
- **Checkpoint-based task completion** — Computer Use tracks milestones (compose opened → fields filled → send pressed → compose closed) and stops when all checkpoints are met. No more wasted calls after successful completion.
- **Task type detection** — auto-classifies tasks (email, form, navigate, draw, file_save) and applies appropriate checkpoint templates.
- **Smart early termination** — when Claude says "done" and ≥75% checkpoints confirmed, accepts completion immediately.
- **Auto-config on first run** — `clawdcursor start` auto-detects providers without needing `clawdcursor doctor`.
- **Universal provider support** — any OpenAI-compatible endpoint works via `--base-url`.
- **CLI model selection** — `--text-model` and `--vision-model` flags.

### Fixed
- **Email domain extraction bug** — "send to user@hotmail.com" no longer navigates to hotmail.com. Email addresses are stripped before URL matching.
- **Verification override bug** — verification no longer contradicts confirmed checkpoint completion. Skipped when ≥50% checkpoints met.
- **Context loss between layers** — Computer Use now receives full context of what pre-processing already did.
- **Drawing quality** — minimum 50px drag distances enforced via system prompt.
- **OpenClaw credential discovery** — multi-provider scan, template variable resolution, no false overrides.
- **Pipeline gate** — Action Router always runs, shortcuts work everywhere.

### Changed
- Pipeline pre-processes "open X and Y" tasks — opens app via Action Router (free), then hands remaining task to deeper layers.
- Smart Interaction detects visual loop tasks (draw, paint) and skips to Computer Use.
- Computer Use system prompt includes Snap Assist handling and drawing guidelines.

## [0.6.2] - 2026-02-28 — Universal Provider Support, Auto-Config

### Added
- **Auto-config on first run** — `clawdcursor start` auto-detects and configures providers without needing `clawdcursor doctor` first. Doctor is now optional for fine-tuning.
- **Universal provider support** — any OpenAI-compatible endpoint works. Not limited to 7 hardcoded providers. Use `--base-url` + `--api-key` for custom endpoints.
- **CLI model selection** — `--text-model` and `--vision-model` flags on start command.
- **Dynamic OpenClaw provider mapping** — reads ALL providers from OpenClaw config, not just known ones. NVIDIA, Fireworks, Mistral, etc. work automatically.

### Changed
- `clawdcursor start` now auto-runs setup if no config exists (non-interactive)
- Provider detection accepts any provider name, falling back to OpenAI-compatible API
- `detectProvider()` returns 'generic' for unknown providers instead of defaulting to 'openai'

## [0.6.1] - 2026-02-28 — Keyboard Shortcuts, Pipeline Fixes

### Added
- **Keyboard shortcuts registry** (`src/shortcuts.ts`) — 30+ common actions mapped to direct keystrokes. Scroll, copy, paste, undo, reddit upvote/downvote, browser shortcuts, and more. Zero LLM calls.
- **Fuzzy shortcut matching** — "scroll the page down" fuzzy-matches to scroll-down shortcut. Context-aware matching for social media actions.
- **Router telemetry** — Action Router now logs match type, confidence, and shortcut hits.
- **CDP→UIDriver fallback** — Smart Interaction falls back to accessibility tree automation when browser CDP path fails.
- **Gmail, Outlook, Hotmail** added to Browser Layer site map.

### Fixed
- **Pipeline gate bug** — Action Router was gated behind `!isBrowserTask`, causing shortcuts to be skipped for browser-context tasks (e.g., "reddit upvote" matched browser regex but should use shortcut). Action Router now always runs after Browser Layer.
- **URL extraction false positives** — "open gmail and send email to foo@bar.com" no longer extracts `bar.com`. URL extraction now isolates the navigation clause before matching.
- **Reliable force-stop** — `clawdcursor stop` now force-kills lingering processes via PID file.
- **Provider label inference** — startup logs now clearly show text and vision provider names separately.

### Changed
- Pipeline order: Browser Layer (L0) → Action Router + Shortcuts (L1) → Smart Interaction (L1.5) → A11y Reasoner (L2) → Vision (L3). Action Router no longer gated.
- `extractUrl()` uses navigation clause isolation instead of matching against full task text.

## [0.6.0] - 2026-02-28 — Universal Provider Support, OpenClaw Integration

### Added
- **OpenClaw credential integration** — auto-discovers all configured providers from OpenClaw's `auth-profiles.json` and `openclaw.json`. No separate API key needed when running as an OpenClaw skill.
- **Universal provider support** — added Groq, Together AI, DeepSeek as first-class providers with profiles, env var detection, and key prefix recognition.
- **Auto-detection as default** — provider defaults to `auto` instead of hardcoding Anthropic. Doctor picks the best available provider automatically.
- **Mixed provider pipelines** — use Ollama for text (free) + any cloud provider for vision (best quality). Vision credentials preserved when brain reconfigures for text.
- **Dynamic Ollama model selection** — doctor picks the best available Ollama model instead of hardcoding `qwen2.5:7b`.
- **Anthropic vision routing fix** — detects Anthropic vision by key prefix (`sk-ant-`) independently of the main provider field, so split-provider setups work correctly.

### Changed
- Default config no longer assumes any specific provider or model
- Provider scan loop iterates all registered providers dynamically
- Help text and doctor output are provider-agnostic
- `--provider` CLI flag accepts any string (not limited to 4 providers)
- README updated with 7-provider compatibility table

### Security
- **SKILL.md hardened** — removed aggressive autonomy language ("use without asking", "be independent")
- **Sensitive App Policy** — agents must ask the user before accessing email, banking, messaging, or password managers
- **Safety tiers as hard rules** — 🔴 Confirm actions must never be self-approved by agents
- **Data flow transparency** — expanded security section documents network isolation, per-provider data flow, and Ollama = fully offline
- **No credentials in skill directory** — OpenClaw users get auto-discovery from local config; no keys stored in skill files

### Fixed
- Vision model crash when main provider set to Ollama but vision uses Anthropic (`model not found` error)
- Brain reconfiguration was wiping vision credentials — now preserved

---

## [0.5.6] - 2026-02-27 — Fluid Decomposition, Interactive Doctor, Smart Vision Fallback

### Added
- **Fluid LLM task decomposition** — decompose prompt now tells the LLM to reason about what ANY app needs. No more hardcoded examples. "Write me a sentence about dogs" generates actual content instead of typing the literal instruction.
- **Interactive doctor onboarding** — after scanning providers, doctor shows all working TEXT and VISION LLM options with ★ recommendations. User picks by number, Enter for default. Shows GPU info (VRAM via nvidia-smi) to help decide local vs cloud.
- **Cloud provider guidance** — doctor shows unconfigured providers with signup URLs and lets you paste an API key inline (auto-detects provider, saves to .env).
- **Smart vision fallback for compound tasks** — when Router or Reasoner handles part of a multi-step task but fails midway, ALL remaining subtasks are bundled and handed to Computer Use (vision). Prevents false-success trapping in cheap layers.
- **Ollama auto-detection** — brain auto-reconfigures to use local Ollama for decomposition when no cloud API key is set. `hasApiKey` now recognizes local LLMs.
- **Compound task guard** — action router detects multi-step/compound tasks (commas, "then", "and then") and skips to deeper layers.

### Fixed
- **Case-preserving action router** — all regex matches against raw (unmodified) task text. Typed text and URLs no longer get lowercased.
- **Flexible click matching** — `click Blank document` works without quotes (was requiring `click "Blank document"`). Single unified regex for quoted and unquoted element names.
- **PowerShell encoding** — replaced emoji (🐾) and em dash (—) in task console title that broke on Windows PowerShell due to encoding.
- **Stale config** — `.clawdcursor-config.json` now correctly reflects Ollama when doctor detects it (was stuck on Anthropic).
- **Brain provider mismatch** — decomposition no longer calls Anthropic API when only Ollama is available.

### Changed
- **`npm run setup`** — new script that builds and registers `clawdcursor` as a global command via `npm link`. Works on Windows, macOS, and Linux.
- **Stop/kill port validation** — port input is now sanitized (parseInt + range check 1-65535) to prevent command injection
- **Kill health verification** — kill command now verifies `/health` returns a Clawd Cursor response before force-killing
- **Install instructions updated** — README and docs now use `npm run setup`

### Test Results
| Task | Pipeline Path | Steps | LLM Calls | Time | Result |
|------|--------------|-------|-----------|------|--------|
| Open Notepad | Action Router | 1 | 0 | 1.5s | ✅ |
| Open Notepad + write haiku | Router → Smart Interaction → Computer Use | 6 | 7 | 58.8s | ✅ Verified |
| Open Google Doc in Edge + write sentence | Browser → Computer Use | 17 | 9 | 78.8s | ✅ Verified |

## [0.5.5] - 2026-02-26 — Install/Uninstall, OpenClaw Auto-Registration, Doctor UX

### Added
- **`clawdcursor install`** — one command to set up API key, configure pipeline, and register as OpenClaw skill
- **`clawdcursor uninstall`** — clean removal of all config, data, and OpenClaw skill registration
- **Doctor auto-registers as OpenClaw skill** — symlinks into `~/.openclaw/workspace/skills/clawdcursor`
- **Doctor quick fix commands** — shows exact commands for missing text LLM and vision LLM in summary
- **Dashboard favorites** — star commands to save them, click to re-run, persists across server restarts
- **Credential detection** — warns when starring tasks that contain API keys or passwords
- **OS tabs on website** — Windows/macOS/Linux with auto-detect
- **Post-build help message** — shows all available commands after `npm run build`
- **Dynamic OS detection** — system prompt uses actual OS instead of hardcoded "Windows 11" (thanks @molty)

### Fixed
- **Windows skill detection** — removed `requires.bins` from SKILL.md; OpenClaw's `hasBinary()` doesn't handle Windows PATHEXT (`.exe`/`.cmd`), causing the skill to show as "missing" even when node is installed

### Changed
- **SKILL.md rewritten** — agent identity shift framing, trigger lists, CDP direct path, async polling, error recovery
- **Security hardened** — agents cannot self-approve confirm-tier actions, autonomous use scoped to read-only
- **Privacy language clarified** — explicit per-provider data flow
- **Website Get Started simplified** — 3 lines, commands shown in terminal post-build
- **Anthropic text model updated** — `claude-haiku-4-5` (was `claude-3-5-haiku-20241022`)

## [0.5.4] - 2026-02-25 — SKILL.md Rewrite + Security Hardening

### Changed
- **Privacy language clarified** — explicit per-provider data flow (Ollama = fully local, cloud = data to that API only)
- **Added homepage and source URLs** to skill metadata
- **Removed hard-coded paths** from SKILL.md
- **Security section expanded** — includes localhost bind verification command
- **Security scan addressed** — all flagged documentation gaps resolved

## [0.5.3] - 2026-02-25 — SKILL.md Rewrite for Agent Autonomy

### Changed
- **SKILL.md rewritten** — agents now understand they have full desktop control and stop asking users to do things they can do themselves
- **Agent identity shift framing** — blockquote at top overrides default "I can't do desktop things" behavior
- **"When to Use This" trigger list** — comprehensive decision framework for when to reach for Clawd Cursor
- **Two paths documented** — REST API (port 3847) for full desktop control, CDP Direct (port 9222) for fast browser reads
- **Async flow clarified** — concrete polling pattern agents can follow step-by-step
- **Error recovery table** — 8 common problems with exact solutions
- **Expanded task examples** — cross-app workflows, data extraction, verification scenarios
- **README** — added OpenClaw Integration section

## [0.5.2] - 2026-02-25 — Web Dashboard + Browser Foreground Focus

### Added
- **Web Dashboard** — full single-page UI served at `GET /` (port 3847). Task submission, real-time logs, status indicators, approve/reject for safety confirmations, kill switch. Dark theme, fully responsive, zero external dependencies.
- **`clawdcursor dashboard`** — CLI command to open the dashboard in your default browser
- **`clawdcursor kill`** — CLI command to send a stop signal to the running server
- **`GET /logs`** — API endpoint returning last 200 log entries with timestamps and levels
- **Browser foreground focus** — Playwright navigation now brings Chrome to the front via `page.bringToFront()` + OS-level window activation (PowerShell `SetForegroundWindow` on Windows, `osascript` on macOS). The AI acts like a visible cursor — you see everything it does.
- **Console hook** — `hookConsole()` intercepts all server logs for the dashboard log feed with auto-classification (error/success/warn/info)

### Changed
- **Smart task handoff** — Browser layer no longer uses regex word lists to detect multi-step tasks. Pure navigation ("open youtube") completes in browser layer; anything more complex falls through to SmartInteraction where the LLM plans the steps. No more missed verbs.

### Architecture
```
Layer 0: Browser (Playwright) — navigate + foreground focus
    ↓ more than navigation? → fall through
Layer 1: Action Router — regex patterns, zero LLM calls
    ↓ no match? → fall through
Layer 1.5: Smart Interaction — 1 LLM call plans steps, CDP/UIDriver executes
    ↓ failed? → fall through
Layer 2: Accessibility Reasoner — reads UI tree, cheap LLM
    ↓ failed? → fall through
Layer 3: Screenshot + Vision — full screenshot, Computer Use API
```

## [0.5.1] - 2026-02-23 — HD Screenshots + Focus Stability

### Fixed
- **HD screenshots** — LLM resolution increased from 1024px to 1280px (scale 2x instead of 2.5x). Claude can now reliably identify toolbar icons, buttons, and small UI elements.
- **JPEG quality** — bumped from 55 to 65 for clearer icon identification
- **Window focus stability** — `Win+D` minimizes all windows before task execution, preventing the Clawd terminal from stealing focus from target apps
- **Paint drawing reliability** — pencil tool guidance in system prompt, mandatory checkpoint after tool selection
- **Stale file cleanup** — restored `get-windows.ps1` shim (still referenced by accessibility.ts), removed dead `setup.ps1` and `get-ui-tree.ps1`

### Performance (Paint stickman benchmark)
| Metric | v0.5.0 | v0.5.1 |
|--------|--------|--------|
| Time | ~250s | **55s** |
| API calls | 30 | **6** |
| Success rate | ~50% | ~90% |

## [0.5.0] - 2026-02-23 — Smart Pipeline + Doctor + Batch Execution

### Added
- **`clawdcursor doctor`** — auto-diagnoses setup, tests models, configures optimal pipeline
- **3-layer pipeline** — Action Router → Accessibility Reasoner → Screenshot fallback
- **Layer 2: Accessibility Reasoner** (`src/a11y-reasoner.ts`) — text-only LLM reads the UI tree, no screenshots needed. Uses cheap models (Haiku, Qwen, GPT-4o-mini).
- **Batch action execution** — Claude returns multiple actions per response (3.6 avg), skipping screenshots between batched actions. Drawing tasks execute 10+ actions in a single API call.
- **Focus hints** — each screenshot includes a FOCUS directive telling Claude where to look, reducing output tokens and decision time
- **Auto-maximize** — apps launched via Action Router are automatically maximized (`Win+Up`) for consistent layout
- **Region capture** — `captureRegionForLLM()` crops screenshots to specific areas (2-30KB vs 58KB full)
- **Checkpoint strategy** — screenshots only after critical state changes (app open, dialog appear), not after every action
- **Multi-provider support** — Anthropic, OpenAI, Ollama (local/free), Kimi. Same codebase, auto-detected.
- **Provider model map** (`src/providers.ts`) — auto-selects cheap/expensive models per provider
- **Self-healing** — doctor falls back if a model is unavailable (e.g., Haiku → Qwen). Circuit breaker disables failing layers at runtime.
- **Streaming LLM responses** — early JSON return saves 1-3s per call
- **Combined accessibility script** (`scripts/get-screen-context.ps1`) — 1 PowerShell spawn instead of 3
- **Benchmark harness** (`test-perf-comparison.ts`)

### Performance
- Screenshots: 120KB → ~80KB, 1280px target (HD for reliable icon identification)
- JPEG quality: 70 → 65
- Delays: 200-1500ms → 50-600ms across the board
- System prompts: ~60% smaller (fewer tokens per call)
- Accessibility tree: filtered to interactive elements only, 3000 char cap
- Taskbar cache: 30s TTL (was queried every call)
- Screen context cache: 500ms → 2s TTL

### Benchmarks

| Task | v0.4 | v0.5 (Ollama, $0) | v0.5 (Anthropic) | v0.5 + Batch |
|------|------|--------|---------|---------|
| Calculator | 43s | 2.6s | 20.1s | — |
| Notepad | 73s | 2.0s | 54.2s | — |
| File Explorer | 53s | 1.9s | 22.1s | — |
| Paint stickman | ~250s (30 calls) | — | ~124s (19 calls) | **101s (11 calls)** |
| GitHub profile | — | — | ~106s (15 calls) | — |

## [0.4.0] - 2026-02-22 — Native Desktop Control

**VNC removed.** Clawd Cursor now controls the desktop natively via @nut-tree-fork/nut-js. No VNC server required.

### Breaking Changes
- `--vnc-host`, `--vnc-port`, `--vnc-password` CLI flags removed
- `VNC_PASSWORD`, `VNC_HOST`, `VNC_PORT` environment variables no longer used
- `rfb2` dependency removed
- `setup.ps1` no longer installs TightVNC

### Added
- `NativeDesktop` class (`src/native-desktop.ts`) — drop-in replacement for VNCClient
- Direct screen capture via @nut-tree-fork/nut-js (~50ms vs ~850ms)
- Direct mouse/keyboard control via OS-level APIs
- Simplified onboarding: `npm install && npm start`

### Performance
- Screenshots: ~850ms → ~50ms (17× faster)
- Connect time: ~200ms → ~38ms (5× faster)
- Simple task (Google Docs sentence): ~120s → ~102s
- Complex task (GitHub → Notepad → save): ~200s → ~156s

### Removed
- VNC server dependency (TightVNC)
- `rfb2` npm package
- VNC-related CLI flags and environment variables
- BGRA→RGBA color swap (nut-js returns RGBA natively)

## [0.3.3] - 2025-03-15

### Bulletproof Headless Setup
- setup.ps1 now completes end-to-end in a single run on fresh systems, even in non-interactive/headless AI agent shells
- Generate random VNC password when `--vnc-password` not provided non-interactively
- Replace `Start-Process -NoNewWindow -Wait` with `-PassThru -WindowStyle Hidden` + try/catch (msiexec crash fix)
- Wrap `Start-Service` in its own try/catch (post-install crash fix)
- Replace all emoji with ASCII tags for cp1252 headless terminal compatibility

## [0.3.1] - 2025-03-10

### SKILL.md Security Hardening
- Added YAML frontmatter, explicit credential declarations, privacy disclosure, and security considerations for ClaWHub publishing.

## [0.3.0] - 2025-03-01

### Performance Optimizations (~70% faster)
- Screenshot hash cache — skips LLM calls when the screen hasn't changed
- Adaptive VNC frame wait — captures in ~200ms instead of fixed 800ms
- Parallel screenshot + accessibility fetch — runs concurrently via Promise.all
- Accessibility context cache — 500ms TTL eliminates redundant PowerShell queries
- Async debug writes — no longer blocks the event loop
- Exponential backoff with jitter — better retry resilience for API calls

## [0.2.0] - 2025-02-21

### 🚀 Major: Anthropic Computer Use API

Clawd Cursor now supports Anthropic's native Computer Use API (`computer_20250124`) as the **primary execution path**. This is a fundamentally different approach — the full task goes directly to Claude with native computer use tools. No decomposition, no routing. Claude sees screenshots, plans, and executes natively.

### Dual Execution Paths

The agent now has two separate code paths selected by provider:

- **Path A — Computer Use API** (`--provider anthropic`): Full task sent to Claude with `computer_20250124` tool. Claude sees the screen, plans multi-step sequences, and executes them natively. Handles complex, multi-app workflows reliably.
- **Path B — Decompose + Action Router** (`--provider openai` / offline): Original approach from v0.1.0. Parse task → subtasks → Action Router (UI Automation, zero LLM) → Vision fallback. Faster and cheaper for simple tasks, works without an API key.

### Added

- **Anthropic Computer Use integration** — native `computer_20250124` tool type with `anthropic-beta: computer-use-2025-01-24` header
- **Adaptive delays** — per-action timing: 1000ms for app launch, 800ms for navigation, 100ms for typing, 300ms default
- **Verification hints** — post-action verification prompts after each Computer Use step
- **Mouse drag** — `mouseDrag`, `mouseDown`, `mouseUp` with smooth interpolation between points
- **Bulletproof system prompt** — planning rules, ctrl+l for URL navigation, recovery strategies for failed actions
- **Display scaling** — automatic resolution scaling to 1280×720 for Computer Use API compatibility
- **Vision model** — `claude-sonnet-4-20250514` for Computer Use path

### Test Results

| Task | Time | API Calls | Result |
|------|------|-----------|--------|
| Google Docs: open Chrome, go to Docs, write a paragraph | 187s | 14 | ✅ All succeeded |
| GitHub: open Chrome, navigate to profile, screenshot | 102s | — | ✅ All succeeded |
| Notepad: open, write haiku, save to desktop | ~180s | — | ✅ File saved correctly |
| Paint: draw a stick figure | ~90s | 16 | ✅ Drawing completed |

### Breaking Changes

- **Provider selection now determines execution path.** `--provider anthropic` uses Computer Use API (Path A). `--provider openai` or no provider uses the original Decompose + Action Router pipeline (Path B). This is a fundamental change in behavior — the same task will execute via completely different code paths depending on the provider.

### Performance Characteristics

| | Path A (Computer Use) | Path B (Action Router) |
|---|---|---|
| Best for | Complex multi-step tasks | Simple single-action tasks |
| Reliability | Very high | Good for supported patterns |
| Speed | ~90–190s for complex tasks | ~2s for simple tasks |
| Cost | Higher (multiple API calls with screenshots) | Lower (1 text call or zero) |
| Offline | No | Yes (for common patterns) |

## [0.1.0] - 2025-01-15

### Initial Release

- Action Router with Windows UI Automation — 80% of common tasks with zero LLM calls
- Vision fallback for complex/unfamiliar UI
- Smart task decomposition (single text-only LLM call)
- Three-tier safety system (Auto / Preview / Confirm)
- REST API and CLI interface
- Windows setup script
