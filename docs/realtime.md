# clawdcursor realtime

Hold a key, say what you want done, let go. Your own AI agent (Claude Code or Codex) does it on your desktop through clawdcursor.

```
clawdcursor realtime
```

Run it in a terminal. Plain `clawdcursor` in a terminal starts realtime too; without a terminal, `clawdcursor` alone still prints the help.

The speech is turned into text on your computer by an open-source model (NVIDIA Parakeet, run with sherpa-onnx). The text is handed to your agent, which carries it out with clawdcursor, and clawdcursor's on-screen pill, labelled "Realtime" for the run, shows the work as it happens. There is no spoken reply, no cloud speech service, no API key and no cost beyond your agent's own subscription. If your environment has an `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` and Claude Code is also signed in to your Claude plan, realtime starts Claude Code without them, so it runs on the plan and not on that key's account, and says so at the start (`Claude Code runs on your sign-in (claude.ai, max subscription): ANTHROPIC_API_KEY in the environment is not passed to it.`). If Claude Code is not signed in to a plan and would run on such a key, realtime asks before it starts: use the key (requests are billed to that key's account), or stop and sign in (run `claude` once and sign in). With no terminal to ask in, it does not start. Set `CLAWDCURSOR_ALLOW_API_KEY=1` to run on the key without the question. Codex is treated the same way: a `CODEX_API_KEY` in the environment is not passed to a Codex that is signed in to a plan, and a Codex signed in with an API key is asked about first. A switch on the pill menu never moves to an agent that is on a key.

## What you need

- **Claude Code or Codex**, installed and signed in. When both are installed, Claude Code is used; `--agent codex` picks Codex.
- **A microphone.**
- **A one-time download of about 488 MB** for the speech model (about 640 MB once unpacked; the wake word uses the same model, there is no second one), plus three small npm packages for the speech engine, microphone and keyboard hook. Started in a terminal, the first `clawdcursor` or `clawdcursor realtime` asks the one-time desktop-control consent (below) and then installs the add-on and the speech model on its own: it says `Setting up realtime (Ctrl+C cancels).` and prints each step with its size. With no terminal it downloads nothing and prints the exact command to run; `--yes` installs there too.
- **The speech model is chosen for you.** The default is Parakeet 0.6B v3 (25 languages, Open ASR average word error rate 6.34). If this computer decodes 2 s of speech slower than 0.7 s with it and the system language is English, realtime downloads Parakeet 110M (108 MB, English only, word error rate 7.49, about 2-5 times faster), tries it, and uses it if it passes, which also brings the wake word back. A model you pick in the pill's menu is never replaced. The check runs at every start.
- Windows (x64 or ARM64), macOS on Apple silicon, or Linux (x64 or ARM64, an X11 session). Any other machine, macOS on Intel for one, is told so before anything is downloaded: `clawdcursor realtime has no microphone build for <platform>-<arch> (supported: Windows x64/arm64, macOS Apple silicon, Linux x64/arm64).`
- **macOS only:** Microphone permission and Input Monitoring for your terminal, and the Xcode Command Line Tools (`xcode-select --install`) for the small helpers realtime builds on first use. See [macOS permissions](#macos-permissions).
- The one-time desktop-control consent, as for any agent that drives the desktop. A first start in a terminal asks for it (the same question as `clawdcursor consent`); with no terminal, run `clawdcursor consent` first.

Nothing is installed globally. The packages go into `~/.clawdcursor/voice/deps` and the model into `~/.clawdcursor/voice/models`; delete `~/.clawdcursor/voice` to remove them.

## Use it

```
clawdcursor realtime
Ready (claude, Sonnet 5.5): tap Ctrl+Win to talk hands-free, or hold it to talk and release to send, or say 'hey realtime', or type here. "stop" cancels. Ctrl+C to quit.
```

The terminal stays an interface: it prints the conversation (what you said, "On it.", the result), and a line you type there and send with Enter is a request, like one said holding the hotkey (no wake word needed). A typed `y` or `n` (or `yes` / `no`) answers a question card. A typed `exit` or `quit` ends realtime, as Ctrl+C does; it is never sent to the agent. The conversation is shown under the pill too, on Windows and macOS.

`clawdcursor realtime` prints Ready as soon as the hotkey is live. The microphone is opened at the start too, so that "hey realtime" can be heard (realtime starts dormant: see below); on a computer too slow for the wake word it is closed again at once (`Wake word off: this PC is too slow for it; tap Ctrl+Win.`) and opens when you first hold or tap the hotkey. The speech model, clawdcursor and your agent keep loading in the background, in parallel (no request is sent to the model until you speak). If you talk before they are up, it says `Still loading the speech model ...` or `Still starting clawdcursor ...` once, and your request waits and then runs, in order. If one of them cannot start, it says why and stops. Hold the hotkey, speak, release. The transcript is printed in the terminal (`You: ...  (0.4 s)`, the time from release to text), the request goes to the agent, and the agent's one-line result is printed when it finishes (`Done in 12.3 s: ...`).

- **Follow-ups work.** With Claude Code every request goes to one long-running conversation, so "now the second one" refers to what you just did. Codex takes one prompt per run, so with Codex each request starts a new run and has no memory of the last one; the ready line says so.
- **After a stop, the next request knows what was going on.** A stop ends the agent's conversation, so the request after a run that was stopped, ran out of time or failed starts with one short note: your own words for that request, how it ended and after how long, and the names of the tools it had called. Nothing read from the screen and nothing the agent wrote is in it. "What took you so long?" after a stop is answered from that note. A run that ends normally clears it, and a note older than 10 minutes is not sent.
- **One request at a time.** If you hold the hotkey while a request is running, your next request is recorded and queued (`queued`), then runs when the first one finishes.
- **Transcribed as you talk.** At natural pauses (about 0.3 s of quiet, after at least 1.5 s of speech) the part so far is transcribed in the background, so on release only the last part is left to decode.
- **Short or silent recordings are ignored** (under 0.3 seconds, or no speech found). A recording stops at 60 seconds.

### Options

| Option | |
|---|---|
| `--hotkey <keys>` | The hold-to-talk keys. Either two or more modifiers held together, for example `Ctrl+Win`, or at least one modifier plus one key, for example `Ctrl+Alt+Space` or `Ctrl+Shift+F9` (modifiers: Ctrl, Alt/Option, Shift, Cmd/Win/Super; keys: Space, F1-F24, A-Z, 0-9 and so on). Default: `Ctrl+Win` on Windows, `Ctrl+Cmd` on macOS, `Ctrl+Super` on Linux. |
| `--agent claude\|codex` | Which agent to use. |
| `--model <model>` | The model for this run (Claude: `sonnet`, `opus`, `haiku` or a full name; Codex: its model name). The saved choice is the one `clawdcursor doctor --setup` picked. |
| `--no-instant` | Send every request to the agent: no instant commands (below). |
| `--save-audio <dir>` | Debugging only: also write each recording to `<dir>` as a WAV file. By default no audio is saved. |
| `--yes` | Download the add-on, packages and model without asking. |

`clawdcursor hotkey` chooses the keys once and saves them; `--hotkey` overrides the saved choice for one run.

The hotkey is only observed, not swallowed: the key press also reaches the program that has focus. That is why the default is held modifiers alone: a chord such as Ctrl+Win types nothing, and some apps already own combinations like Ctrl+Alt+Space (the Claude desktop app does). While you hold a modifier-only chord, pressing any other key (for example Windows' own Ctrl+Win+D) abandons the recording without sending it, and Shift or Alt held as well are ignored. `clawdcursor realtime` sends no keys of its own while you hold the chord.

## Agent and model

`clawdcursor doctor --setup` has a Realtime step: choose Claude Code (its own default model, Sonnet 5.5, Opus 5.5 or Haiku 5.5) or Codex (its default). Plain `clawdcursor doctor` in a terminal offers the same step after its checks. The choice is saved in `realtime.json` in the clawdcursor folder; changing it there keeps everything else the pill menu saved (wake word, microphone, speech model). `--agent` and `--model` override it for one run, and the Ready line names the model, for example `Ready (claude, Sonnet 5.5)`.

**How the agent works.** It picks the route by what the task is on, and acts without looking whenever the result is predictable:

- **A web task that does not need your sign-ins** (a search, looking something up, reading or filling in a public page, an online test) goes through clawdcursor's `browser` tool: the page opens in clawdcursor's own browser (its own profile, beside yours), and is read and driven through its DOM (`page_context`, `read_text`, `click` by visible text, `type`, `select_option`), with no screenshots.
- **A site you are signed in to** (your mail, bank, accounts) is driven in your own browser by element names. Your browser is never restarted.
- **A desktop app** is driven by element names, visible labels and keyboard shortcuts, without a screenshot first.
- **Drawing, or placing or moving things on a canvas or board,** starts with one screenshot to find the canvas and its objects; every stroke or move then goes in one batch (up to 40 steps), followed by one check of the changed area.
- Anywhere else, a screenshot comes only after an action by name has failed.

"The note", "this", "it", "here" and "the window" mean what is in the app in front; no other app is opened for them.

## Hands-free

Holding the hotkey is push-to-talk, as above. A **tap** (a press shorter than a third of a second) starts hands-free listening instead: the microphone stays open, you speak when you like, and a pause of about a second ends what you said.

- **What it acts on.** Hands-free hears everything near the microphone (a call, a video, a song), so it acts only on what is clearly for it, decided on your computer with no model: an instant or media command; a short sentence that starts with a command verb ("open", "write", "search", "play", "send" ...) or a question word; a short follow-up to the last request ("make it bigger", "and the second one too") begun within 20 seconds of its answer; a question put to realtime itself in that time, at any length ("what do you mean ...", "why did you ...", "what took you so long", "can you hear me"); anything that starts with "hey realtime"; or your answer to an open question on the pill. A short reaction or reply in front of an instruction does not hide it: in "Perfect. Now add another one." or "Looks good, close it", the reaction is set aside and the rest is judged; so are "thanks", "love it" and "that's great", and "yes", "no" or "okay" followed by a comma or full stop. A reaction by itself ("Perfect.") asks for nothing. Anything else is not sent to the agent: realtime goes dormant instead.
- **The pill's right-click menu (Windows and macOS).** It shows what realtime is doing (Ready, Listening, Working, Waiting for you, Microphone lost) and lets you change things without leaving the pill: **Model** (the Claude Code and Codex that are installed, Claude's models from most to least capable; the new model starts with your next request, in a fresh conversation, never in the middle of one), **Speech model** (Parakeet 0.6B v3, 25 languages and the most accurate, or Parakeet 110M, English only, smaller and faster; a model that is not downloaded shows its size and a Download row, and nothing is downloaded until you pick that row; the choice is checked against the published hash, used as soon as it is in place, and the wake-word speed check runs again with it), **Wake word** on or off, **Microphone** (any input device), **Change hotkey...** (press the new keys; Esc cancels; it asks again if the keys are not allowed, as `clawdcursor hotkey` would), then Pause or Resume, Stop and Quit (the menu also has a **Lessons (N)** row and **Send report...**). While realtime is dormant or idle the pill also has a play button (Listen), which does what a tap of the hotkey does. Linux shows the ordinary pill while the agent works, without realtime's thread lines or menu; realtime's messages print in the terminal there. "hey realtime" is also recognized said as one word ("heyrealtime"). Each choice is saved in `realtime.json` and used at once.
- **Always for you after a tap or a wake.** When you tap the hotkey or say "hey realtime", the next thing you say is taken as meant for realtime, whatever it is, without the check above. Only one lone word ("okay", "um", "and", "yes", "no") right after is ignored, and it keeps listening for you; a lone filler or "and" is never sent, even after a task. A request of four words or fewer waits 1.2 s for the rest of the sentence, so a pause in the middle of it does not split it in two (an instant command does not wait). Something that sounds unfinished (ending on "the", "of", "and", "to" or a comma) waits up to 3 s for the rest, whatever its length. What hands-free speech does while a request is running is under **Interrupting**, next.
- **Interrupting.** You can talk over a running request, hands-free:
  - **"Hey realtime"** stops it at once and drops what was queued. What you say after the phrase is the new request ("hey realtime, open Notepad instead"); the phrase alone stops the work and listens for your next request. This works while realtime is dormant too, and there it is the only thing that interrupts. The line printed names what was heard (`Stopped (heard "hey realtime").`), so a stop you did not expect can be traced.
  - **A stop word** stops it: "stop", "cancel", "wait" or "hold on", also said twice or with "it", "that", "now" or "a second" ("stop it", "wait wait", "hold on a second"). With nothing running, "wait" and "hold on" are ordinary words.
  - **A new instruction that stands on its own** stops the running request and runs instead: two words or more, starting with a command verb ("open the downloads folder", "no, search for flights to Rome"), from speech at least 0.5 s long and at twice the level it takes to be heard at all.
  - **An addition is queued**, not an interruption: anything that starts with "and", "then", "also", "after that", "next" or "when you're done" ("and then save it"), and any instruction that points at the task under way with "it", "that", "this", "them" or "again" ("make it bigger"). A stop ends the agent's conversation, so those wait for the task they are about.
  - **A sentence that starts the way people talk to each other** ("can you ...", "look ...", "tell ...", "give ...", "let ..."), never stops the work: it is queued, as before. So is an instruction too short or too faint to count as an interruption.
  - **A question is queued only when it is put to realtime**: it says "you" or "your" ("are you done?", "how long will you take?"), or it adds to the task ("and then is it saved?"). Any other question ("is it done?") is taken as talk in the room and ignored; ask it again after Done.
  - **Anything else is ignored**: talk in the room, a call, a video. It does not stop the work, it is not queued, and realtime keeps listening (`(not an instruction: ignored while working)`).
  - **The stop lands early.** While a request runs, the start of what you say is transcribed at your first 0.3 s pause and again 1.5 s in, so "stop" or "hey realtime" takes effect then, not after the full pause that ends a sentence. Only the wake phrase and the stop words act this early; a new instruction is judged once it has been heard whole. A sentence that stopped the work this way was said to realtime, whatever the whole of it reads as in the end: realtime stays listening and does not go dormant, sends the sentence on only if it is an instruction ("wait, open Notepad instead"), and takes what you say next as for it (`(not an instruction: listening)`). A question card is answered as before, and with one open "hey realtime, yes" is an answer, not an interruption. On a computer too slow for the wake word there is no early look, and the stop lands when the sentence ends.
  - Requests said holding the hotkey or typed are queued while one runs, as before.
- **Opened while you speak.** In "open Paint and draw a horse", Paint opens as soon as "open Paint and" has been heard, about 1.5 s in (or 2.5 s for a longer name), while you are still talking; the agent then gets the rest with a note that it is done: `Paint is open. Draw a horse.` Only **open**, **switch to** and **go to a site** run this early, and only when "and", "then" or a comma follows the name, so a name cut in half is never opened. If the whole sentence turns out to start differently from what was heard early, nothing more is opened: the whole request goes to the agent, which is told what was opened. Not while a request is running, and not with instant commands off.
- **Agent trace, for a bug report.** Set `CLAWD_AGENT_TRACE=1` and realtime appends each agent run (the request sent, the agent's raw event lines, how it ended and how long it took) to `~/.clawdcursor/logs/realtime-agent-YYYYMMDD.jsonl`. Local only, off by default; the lines can contain text the agent read on screen.
- **Dormant.** After about 45 seconds with nothing said to it (counted from the wake word, the last answer or the last question card), or when what it heard was not for it, realtime goes dormant: the microphone stays open, but only the wake word is listened for. Say **"hey realtime"** or tap the hotkey to wake it. A tap while it listens makes it dormant, and drops the hands-free requests still waiting in the queue (`Dropped N queued requests.`): the one already running continues, and requests you typed or said holding the hotkey stay. Windows shows the microphone as in use while it is open. The wake word is heard by the speech model itself: each time you speak while dormant, the first 2 seconds are transcribed on this computer and checked for "hey realtime" (also as "hey real time", "in real time", "hey ritan" and the like). If it is there, realtime wakes, and anything said after it ("hey realtime, open Paint") is the request (a longer utterance is then transcribed whole to read what follows the phrase). If not, what was heard is thrown away at once: it is not shown, sent or saved. Silence is never transcribed, one transcription runs at a time, and speech that arrives during one is skipped. The wake word needs a computer that decodes 2 s of speech in under 0.7 s (timed at each start; `clawdcursor doctor --setup` shows the result); on a slower one it is off and you tap. To tune it on your own voice, set `CLAWD_WAKE_TRACE=1`: realtime then appends one line per utterance heard while dormant (the time, what was heard as text, woke or not) to `~/.clawdcursor/logs/realtime-wake.log`. No audio is written, and with it unset nothing is.
- **Media.** When realtime itself starts audio (play, next track, previous track, or a request to play something), it goes dormant, so what plays is not taken for speech. Say "hey realtime" or tap to get it back.
- **Answering a question by voice.** When clawdcursor asks a question on its pause card, say the answer. The card listens at once, whatever realtime was doing: if it was dormant there is no wake word to say first, and it goes dormant again once the card is answered.
  - **Yes or no.** Yes is "yes", "yeah", "yep", "yup", "do it", "go ahead", "approve" or "confirm"; no is "no", "nope", "cancel" or "don't". These count in one to four words only ("yes, but only the first one" is not a yes).
  - **Options.** Say the option's name, at any length ("open a new blank canvas"), or its number ("the second one", "the last one"). A near match counts: a word one letter off, split in two or run together ("checker board"). An option named beside "not", "don't" or "anything but" is not picked. If one of the options is "Stop" or "Cancel", saying it picks that option.
  - **A text box.** What you say fills the card's box, as you said it and at any length (`Answered: fifteen.`). On Windows and macOS the box shows your words while you speak. The answer is sent 1.5 seconds after you stop; what you say within that time is added to it. Words that stop mid-sentence ("okay, let's say, um") are not sent: they wait in the box for the rest, and "send it" sends them as they are. You can also change the text in the box and press Send yourself.
  - **Anything else you say to a card with options** goes to the agent as your reply, in your words, the same way: it is not dropped. The agent reads it and acts on it or asks again. A yes or a no that picks none of the options is such a reply too: "sure" or "okay" on a card with Finished and Cancel reaches the agent as you said it.
  - **What does not count.** "Um", "uh", "so" and the like, alone or together, answer nothing; "okay" alone answers only a card with options. A card with a text box or options takes a free answer only when it was said at the microphone (as loud as an instruction that interrupts, for at least 0.2 s), or after "hey realtime" or a tap. A card that came up while realtime was dormant, or with hands-free off, takes every spoken answer that way, a plain "yes" too. Quieter speech, such as talk across the room, answers nothing; realtime then says once `Not heard clearly: say it again closer to the mic, or hold Ctrl+Win to dictate.` A plain card (Resume and End task only, such as "Sign in") takes "yes" and "no" and no free answer, so talk at your desk while you sign in does not end the wait.
  - **The other ways still work.** Holding the hotkey while you dictate always counts and is sent at once, and so is a line typed in the terminal (`y` or `n` too). The card can still be clicked.
- **The pill (Windows and macOS)** shows what it is doing: a microphone with level bars while it really records (Listening), "Transcribing..." after you let go, a dimmed microphone with "Dormant - say 'hey realtime'", and under it the last three lines: what you said, "On it.", the step from clawdcursor's own activity text, and the result. No line is cut: one too long for the pill rolls up row by row like a teleprompter, each row held long enough to read, and it keeps rolling to its end when a newer line dims it. A word is never split unless it is wider than the pill. A finished result fades 8 seconds after it has been shown in full (an instant command's answer after 3). A result over 300 characters ends on a whole word and "…"; the terminal has the same text. On Linux, clawdcursor's usual pill shows while the agent works, without these lines or the menu, and realtime's messages print in the terminal.

Low token use: the steps shown on the pill come from clawdcursor itself and "On it." is local, so the agent only writes the final reply and any question.

## It learns

When a run goes badly (a tool call failed, it took over 60 s, or your next request within 20 s says it was wrong), realtime makes one short review call to your own Claude Code or Codex, with no tools and no clawdcursor server, and shows one sentence that owns the problem and the change for next time. The review is asked for changes that make the next run faster without looking at the screen: acting by element name, the browser tool for a web page, a keyboard shortcut, or fewer and bigger batches. A sentence that recommends a screenshot or clicking by coordinates is not saved, unless the request was drawing or canvas work. A request you make meanwhile goes first and drops the review. The sentence is saved to `~/.clawdcursor/realtime/lessons.md`, plain markdown you can edit (delete a line to make it forget; the pill menu's **Lessons (N)** row opens it). URLs, addresses and file paths are stripped, at most 50 are kept, and up to 5 that share a word with a request go with it as notes that never authorize an action. A line in the file that recommends a screenshot or coordinates is sent only with a drawing or canvas request whose own run was one; it is never removed from your file. Every troubled run is also recorded (no event dump) in `~/.clawdcursor/realtime/runs.jsonl`, the last 200, to attach to a bug report. Nothing leaves the computer except that review call to your own agent.

**Send report (optional, Windows and macOS).** The pill menu's **Send report…** row opens a card, "Realtime would like to send a report to the clawdcursor team. Resume sends it, End task cancels.", with Resume and End task. Resume (or saying yes) sends it; End task (or saying no or cancel) cancels, and realtime says `Report not sent.` Nothing is sent unless you choose Resume. **What is sent:** for each of your last 20 troubled runs, the request as you said it (cut at 300 characters), the correction you made if there was one (200), the time, the reasons it was flagged, the lesson it produced, and each step's tool, action, name, time and error code (a failed step's text is reduced to its result code, or "failed"); your lessons (up to 50); the clawdcursor and add-on versions, operating system and CPU, the agent and model, the speech model, whether the wake word is on, and your anonymous telemetry id when there is one and telemetry is on. **What is never sent:** screenshots, screen text, audio, the text of any step, or runs that did not go wrong. The report is cut to 64 KB, oldest runs first. It goes to `https://telemetry.clawdcursor.com/v1/report` and is kept there 90 days. The exact copy sent is saved in `~/.clawdcursor/realtime/reports/`.

## Instant commands

A few plain spoken commands run straight through clawdcursor's tools with no model, in well under a second. Anything else goes to your agent as before. Leading "please" or "can you" and a trailing "please" are fine.

- open / launch / start an app: "open Paint"
- switch to / focus an app: "switch to Chrome"
- close an app (a normal close, so it still asks to save): "close Notepad", "close this window"
- minimize / maximize an app or this window: "maximize Excel"
- scroll up / scroll down
- go back / go forward
- new tab / close tab
- type some text: "type see you at noon"
- go to a site: "go to youtube", "go to example.com" (a short built-in list of well-known names, or a domain)
- **media keys**: "pause", "play", "resume", "play/pause", "next song" / "skip", "previous track", "mute" / "unmute" (the key toggles), "volume up" / "volume down" (five presses, about 10%; "by 20" is that many percent). These run the moment you say them, even while the agent is working on something else. "Pause the download", "play a song by Adele" and "skip two minutes" go to the agent. Windows and Linux; macOS has no media key names, so there they go to the agent.

A request that **starts by opening something** is split: in "open Paint and draw a horse", "switch to Chrome, then open a new tab" or "go to youtube and search for cats", the first part runs as an instant command and the rest goes to the agent with a note that it is done (`Paint is open. Draw a horse.`). Hands-free, the app opens while you are still speaking (see [Hands-free](#hands-free)). Only open, switch to and go to a site are split off, and only when what follows is an instruction of its own ("open Word and Excel" goes to the agent whole).

What never runs instantly, and always goes to the agent: anything else with a second clause ("close Paint and open Word", "then", a comma); any wording about sending, deleting, paying, buying, submitting or confirming, anywhere in the request ("open Gmail and send the draft" goes whole); pressing Enter or Delete; and anything the matcher is not sure of. A command that needs context ("now draw a clock in it") goes to the agent too.

`--no-instant` turns them off: every request goes to the agent.

If clawdcursor refuses an instant command or it fails, realtime says `Instant command failed (<reason>); passing it to the agent.` and gives the request to the agent once, with the refusal. It is not retried.

## Certainty

Realtime scores each step the agent takes from clawdcursor's own evidence, not from what the agent says: a failure or refusal is 0, a value read back is 95, a window confirmed in front is 90, typing or keys read back is 90, a step by name with no read-back is 70, a click or stroke by coordinates is 40 (the browser tool's click by visible text or selector is a step by name). A screenshot or text read after the steps counts as checking them. The agent is told each step's score and to check once before finishing, never after each step, and only when a step since its last look is under 80%: by reading names (the page's or the window's), or on a canvas with one screenshot of the changed area. The task's certainty is its lowest unchecked step, and it is printed in the Done line, for example `Done in 4.1 s (certainty 95%): ...`, or `Done in 0.6 s (instant, certainty 90%): Opened Paint.` The numbers are in one table in `voice/certainty.ts`.

One clawdcursor serves both the instant commands and the agent: realtime starts it and gives the agent a localhost-only connection (random port, a token made for this session). It is not the `clawdcursor agent` daemon, so a daemon you already run is not touched.

## How to stop

- **Quit realtime:** Ctrl+C in the terminal, or close the terminal window. This ends the agent process it started and its clawdcursor server cleanly, and releases the microphone and keyboard hook.
- **Stop what the agent is doing:** say or type just "stop" or "cancel" (while it works, "wait" and "hold on" too), say "hey realtime", or hold the hotkey and press **Escape**. Hands-free, a new instruction that stands on its own also stops it and runs instead (see **Interrupting** under [Hands-free](#hands-free)). The running request is killed, an open question is closed, and anything queued is dropped (`Stopped (heard "stop").`, `Stopped (typed "stop").`, `Stopped (a new instruction: "open Notepad").` or `Cancelled (Escape).`; `Nothing is running.` when there was nothing to stop). Realtime keeps running, in the state it was in; the next request starts a fresh agent conversation, with a short note about the request that was stopped.
- **A stopped request does nothing more.** A step the agent had already sent to clawdcursor is cancelled with the request, also one that was waiting for your Resume after a Pause, or for you to stop typing. It does not run later. The question the request had asked is closed, and its answer does not reach your next request.
- **Stop on the pill (the square button or the menu's Stop row):** stops the work and keeps realtime and the pill. A double-click on the pill does not stop it. The running request is killed, anything queued is dropped, an open question is closed, and realtime goes dormant (`Stopped (the pill). Say 'hey realtime' or tap Ctrl+Win.`). The pill stays up, and is drawn again if its window closes while realtime runs (at most 3 times in 60 seconds). Stop halts all clawdcursor control (other agents too) until your next request, which gives control back before it runs; if that fails it says to run `clawdcursor resume` and drops the request.
- **Copy a line of the pill (Windows and macOS):** a double-click on a line of the pill copies its text to the clipboard, and the line shows "Copied" for about a second.
- **End realtime itself:** `clawdcursor stop` in a terminal, Ctrl+C, or a typed `exit` or `quit` in realtime's own terminal. Realtime then prints what ended it (`Stopped (clawdcursor stop). Goodbye.`) and exits. Starting `clawdcursor` again gives control back, as `clawdcursor resume` does, and says so in one line.

## When something fails

- **One realtime at a time.** A second `clawdcursor realtime` prints `Realtime is already running (pid N).` and exits. A lock left by a crash is taken over.
- **Microphone lost** (unplugged, or taken by another app): the pill and the terminal say `Microphone lost (<reason>), retrying.`, it reopens the microphone on its own after 1, 2, 5, 10 and then every 30 seconds, and says `Microphone is back.` once audio flows again.
- **clawdcursor's own server stops:** it is started once more. If it stops again within a minute, realtime says so and ends with an error.
- **A request that takes more than 10 minutes** is stopped: `That took too long, so I stopped.`
- **A conversation left alone for 10 minutes** is not continued: the next request starts a new one (Claude Code).

## Safety

Anything ambiguous or irreversible (sending, deleting, paying, closing unsaved work) goes to clawdcursor's pause card on screen, and the answer you give that card, by voice or by click, is the approval. A bare "yes" approves whichever card is open, an irreversible one too: that is by design, so say it only to the card you are looking at. A spoken "yes" that arrives as a new message, with no card open, is just another message to the agent and approves nothing. Only a card clawdcursor itself opened can be answered by voice: the agent cannot answer one, because the channel between realtime and clawdcursor is private to the two processes (a per-run secret the agent never sees) and the agent's route to clawdcursor passes only the standard tool methods. The agent is also told that the request came from speech and may contain transcription mistakes, so it asks on the pause card when it is unsure. Read a transcript that looks wrong before you let a request run on something that matters.

The agent has clawdcursor as its only tool, as with `clawdcursor task`: none of your other MCP servers, plugins, skills or settings are loaded, and it starts in an empty temporary folder.

## Hand-off

clawdcursor waits a few seconds after you last touched the keyboard or mouse before it takes the foreground. So that the key press you just used to talk does not count, `clawdcursor realtime` writes a small stamp (`~/.clawdcursor/run/handoff-<run id>.json`) when you release the hotkey, and clawdcursor ignores input up to that moment plus 300 ms, for the agent this command started only. Anything you type or click after that still makes it wait as usual. The stamp is deleted when you quit.

## Privacy

- Speech recognition runs entirely on your computer. Audio never leaves it. The only thing `clawdcursor realtime` listens on is a local port on `127.0.0.1` (this computer alone), where your agent reaches clawdcursor; it needs a token made for the run.
- Hands-free and dormant keep the microphone open (Windows shows it in use). While dormant, each utterance is transcribed on this computer for the wake phrase and dropped at once: nothing said is shown, sent or kept (unless the opt-in trace above is on, which keeps the text). Audio is otherwise held in memory only while you hold the key or while an utterance is being heard, and is not saved (unless you pass `--save-audio`). The microphone opens briefly as soon as the first key of the chord (Ctrl or Win) goes down, so the start of your sentence is not lost while you press the second key. Nothing from that moment is kept unless the chord is held: if you let go, press another key (Ctrl+C) or the chord does not form within 1.5 s, the microphone closes and what it heard is thrown away. Only the last second before the chord is ever kept. It stays open for about 0.25 s after you release, so a last syllable is not cut. Windows may show the microphone indicator briefly when you press Ctrl or Win.
- The only network use is the one-time download of the packages (npm) and the model (GitHub), which start on their own in a terminal after the one-time consent (Ctrl+C cancels), or only with `--yes` without one. The model is checked against its published size and SHA-256.
- **Telemetry.** The speech model (also the wake word) runs on ONNX Runtime, Microsoft's open-source engine. On Windows, ONNX Runtime can send one diagnostic event about the process (not audio or text) through Windows' own tracing system; the microphone package's documentation (decibri) describes this for its own use of the engine, and says it cannot be fully switched off there. The sherpa-onnx packages say nothing either way, so treat it as possible on Windows. Separately, clawdcursor's own anonymous error reports are on by default (error codes only; never what you say or what is on screen): see [telemetry.md](telemetry.md); `clawdcursor optout` turns them off.
- **Linux:** unpacking the downloaded model needs the `bzip2` program (`sudo apt install bzip2`); without it, setup says so and keeps the download.
- The **text** of your request goes to your own agent (Claude Code or Codex), under that product's own terms, like anything you type to it.

## macOS permissions

clawdcursor already needs Accessibility (see [MACOS-SETUP.md](MACOS-SETUP.md)). `clawdcursor realtime` also needs, for the app you run it from (Terminal, iTerm, VS Code and so on):

- **Microphone.** macOS asks the first time the microphone opens. Allow it under System Settings → Privacy & Security → Microphone.
- **Input Monitoring**, so the push-to-talk hotkey works while another app has focus. Add your terminal under System Settings → Privacy & Security → Input Monitoring, then restart the terminal.
- **Xcode Command Line Tools** (`xcode-select --install`), for the small helpers realtime builds on first use with `swiftc`: the key watcher and the pill.
- **Apple silicon.** macOS on Intel is not supported.

The key watcher reports only modifier keys, Escape and the hotkey's own keys, never what you type. If it cannot be built or run, realtime keeps running without the hotkey and says why, for example `The push-to-talk hotkey is off: the macOS key watcher could not be built: install the Xcode Command Line Tools (run `xcode-select --install`), then restart realtime. Realtime keeps running without it.` (or, when Input Monitoring is missing, a line pointing to System Settings > Privacy & Security). Typing still works.

## Linux and Windows notes

- Linux: the global hotkey is read with the X11 libraries (libuiohook). If the hotkey does nothing on your desktop, try an X11 session.
- Windows: no extra permission. Some security software flags any program that watches the keyboard; the hook here only compares key codes against your hotkey.

## Where the pieces come from

| Piece | Package | License |
|---|---|---|
| Speech recognition | `sherpa-onnx-node` 2.0.4 with the NVIDIA Parakeet TDT 0.6b v3 int8 model | Apache-2.0 (model below) |
| Wake word | the same speech model: the first 2 s of each utterance heard while dormant | (as above) |
| Microphone | `decibri` 5.8.0 | Apache-2.0 |
| Global hotkey | `uiohook-napi` 1.5.5 (Windows, Linux); on macOS a small built-in Swift key watcher | MIT |

All three ship prebuilt binaries. They are installed with `npm ci` from a lockfile shipped with clawdcursor, so every sub-package is pinned and npm checks its integrity hash, with install scripts turned off.

Model attribution: speech recognition uses [NVIDIA Parakeet TDT 0.6b v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA, licensed [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) (license as stated on the model card), converted to ONNX int8 by the [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) project.
