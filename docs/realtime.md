# clawdcursor realtime

Hold a key, say what you want done, let go. Your own AI agent (Claude Code or Codex) does it on your desktop through clawdcursor.

```
clawdcursor
```

Run on its own in a terminal, `clawdcursor` starts realtime (`clawdcursor realtime` does the same). Without a terminal, `clawdcursor` alone still prints the help.

The speech is turned into text on your computer by an open-source model (NVIDIA Parakeet, run with sherpa-onnx). The text is handed to your agent, which carries it out with clawdcursor, and clawdcursor's on-screen pill shows the work as it happens. There is no spoken reply, no cloud speech service, no API key and no cost beyond your agent's own subscription.

## What you need

- **Claude Code or Codex**, installed and signed in. When both are installed, Claude Code is used; `--agent codex` picks Codex.
- **A microphone.**
- **A one-time download of about 640 MB** for the speech model (it is 488 MB to download and about 640 MB once unpacked), plus three small npm packages for the speech engine, microphone and keyboard hook. `clawdcursor realtime` asks before downloading anything, and prints the exact command when there is no terminal to ask in. Pass `--yes` to skip the questions.
- Windows (x64 or ARM64), macOS on Apple silicon, or Linux (x64 or ARM64, an X11 session). macOS on Intel is not supported: the microphone package has no build for it.
- `clawdcursor consent` done once, as for any agent that drives the desktop.

Nothing is installed globally. The packages go into `~/.clawdcursor/voice/deps` and the model into `~/.clawdcursor/voice/models`; delete `~/.clawdcursor/voice` to remove them.

## Use it

```
clawdcursor
Ready (claude): hold Ctrl+Win to talk, release to send. Escape while held, or saying "stop", cancels. Ctrl+C to quit.
```

`clawdcursor realtime` prints Ready as soon as the hotkey and the microphone are live. The speech model, clawdcursor and your agent keep loading in the background, in parallel (no request is sent to the model until you speak). If you talk before they are up, it says `Still loading the speech model ...` or `Still starting clawdcursor ...` once, and your request waits and then runs, in order. If one of them cannot start, it says why and stops. Hold the hotkey, speak, release. The transcript is printed in the terminal (`You: ...  (0.4 s)`, the time from release to text), the request goes to the agent, and the agent's one-line result is printed when it finishes (`Done in 12.3 s: ...`).

- **Follow-ups work.** With Claude Code every request goes to one long-running conversation, so "now the second one" refers to what you just did. Codex takes one prompt per run, so with Codex each request starts a new run and has no memory of the last one; the ready line says so.
- **One request at a time.** If you hold the hotkey while a request is running, your next request is recorded and queued (`queued`), then runs when the first one finishes.
- **Transcribed as you talk.** At natural pauses (about 0.3 s of quiet, after at least 1.5 s of speech) the part so far is transcribed in the background, so on release only the last part is left to decode.
- **Short or silent recordings are ignored** (under 0.3 seconds, or no speech found). A recording stops at 60 seconds.

### Options

| Option | |
|---|---|
| `--hotkey <keys>` | The hold-to-talk keys. Either two or more modifiers held together, for example `Ctrl+Win`, or at least one modifier plus one key, for example `Ctrl+Alt+Space` or `Ctrl+Shift+F9` (modifiers: Ctrl, Alt/Option, Shift, Cmd/Win/Super; keys: Space, F1-F24, A-Z, 0-9 and so on). Default: `Ctrl+Win` on Windows, `Ctrl+Cmd` on macOS, `Ctrl+Super` on Linux. |
| `--agent claude\|codex` | Which agent to use. |
| `--save-audio <dir>` | Debugging only: also write each recording to `<dir>` as a WAV file. By default no audio is saved. |
| `--yes` | Download the add-on, packages and model without asking. |

The hotkey is only observed, not swallowed: the key press also reaches the program that has focus. That is why the default is held modifiers alone: a chord such as Ctrl+Win types nothing, and some apps already own combinations like Ctrl+Alt+Space (the Claude desktop app does). While you hold a modifier-only chord, pressing any other key (for example Windows' own Ctrl+Win+D) abandons the recording without sending it, and Shift or Alt held as well are ignored. `clawdcursor realtime` sends no keys of its own while you hold the chord.

## Agent and model

`clawdcursor doctor --setup` has a Realtime step: choose Claude Code (its own default model, Sonnet 5.5, Opus 5.5 or Haiku 5.5) or Codex (its default). The choice is saved in `realtime.json` in the clawdcursor folder. `--agent` and `--model` override it for one run, and the Ready line names the model, for example `Ready (claude, Sonnet 5.5)`.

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

What never runs instantly, and always goes to the agent: anything with a second clause ("open Paint and draw a clock", "then", a comma); any wording about sending, deleting, paying, buying, submitting or confirming; pressing Enter or Delete; and anything the matcher is not sure of. A command that needs context ("now draw a clock in it") goes to the agent too.

`--no-instant` turns them off: every request goes to the agent.

If clawdcursor refuses an instant command or it fails, realtime says so in one line and gives the request to the agent once, with the refusal. It is not retried.

## Certainty

Realtime scores each step the agent takes from clawdcursor's own evidence, not from what the agent says: a failure or refusal is 0, a value read back is 95, a window confirmed in front is 90, typing or keys read back is 90, a step by name with no read-back is 70, a click or stroke by coordinates is 40. A screenshot or text read after the steps counts as checking them. The agent is told each step's score and to take one screenshot before finishing only when a step since its last look is under 80%. The task's certainty is its lowest unchecked step, and it is printed in the Done line, for example `Done in 4.1 s (certainty 95%): ...`, or `Done in 0.6 s (instant, certainty 90%): Opened Paint.` The numbers are in one table in `voice/certainty.ts`.

One clawdcursor serves both the instant commands and the agent: realtime starts it and gives the agent a localhost-only connection (random port, a token made for this session). It is not the `clawdcursor agent` daemon, so a daemon you already run is not touched.

## How to stop

- **Quit realtime:** Ctrl+C in the terminal, or close the terminal window. This ends the agent process it started and its clawdcursor server cleanly, and releases the microphone and keyboard hook.
- **Stop what the agent is doing:** hold the hotkey and press **Escape**, or say just "stop" or "cancel". The running request is killed and anything queued is dropped; the next request starts a fresh agent conversation.
- **Stop clawdcursor itself:** Stop on the on-screen pill, or `clawdcursor stop` in a terminal. While realtime runs, either one ends realtime too (it prints `Stopped. Goodbye.`). Starting `clawdcursor` again gives control back, as `clawdcursor resume` does, and says so in one line.

## Safety

Speech never approves anything. Anything ambiguous or irreversible (sending, deleting, paying, closing unsaved work) goes to clawdcursor's pause card on screen, and only a click on that card approves it. Saying "yes" or "go ahead" does nothing; to the agent it is just another message. The agent is also told that the request came from speech and may contain transcription mistakes, so it asks on the pause card when it is unsure. Read a transcript that looks wrong before you let a request run on something that matters.

The agent has clawdcursor as its only tool, as with `clawdcursor task`: none of your other MCP servers, plugins, skills or settings are loaded, and it starts in an empty temporary folder.

## Hand-off

clawdcursor waits a few seconds after you last touched the keyboard or mouse before it takes the foreground. So that the key press you just used to talk does not count, `clawdcursor realtime` writes a small stamp (`~/.clawdcursor/run/handoff-<run id>.json`) when you release the hotkey, and clawdcursor ignores input up to that moment plus 300 ms, for the agent this command started only. Anything you type or click after that still makes it wait as usual. The stamp is deleted when you quit.

## Privacy

- Speech recognition runs entirely on your computer. Audio never leaves it, and nothing in `clawdcursor realtime` listens on the network.
- Audio is held in memory only while you hold the key and is not saved (unless you pass `--save-audio`). The microphone opens briefly as soon as the first key of the chord (Ctrl or Win) goes down, so the start of your sentence is not lost while you press the second key. Nothing from that moment is kept unless the chord is held: if you let go, press another key (Ctrl+C) or the chord does not form within 1.5 s, the microphone closes and what it heard is thrown away. Only the last second before the chord is ever kept. It stays open for about 0.25 s after you release, so a last syllable is not cut. Windows may show the microphone indicator briefly when you press Ctrl or Win.
- The only network use is the one-time download of the packages (npm) and the model (GitHub), after you say yes. The model is checked against its published size and SHA-256.
- The **text** of your request goes to your own agent (Claude Code or Codex), under that product's own terms, like anything you type to it.

## macOS permissions

clawdcursor already needs Accessibility (see [MACOS-SETUP.md](MACOS-SETUP.md)). `clawdcursor realtime` also needs, for the app you run it from (Terminal, iTerm, VS Code and so on):

- **Microphone.** macOS asks the first time the microphone opens (first time you hold the hotkey). Allow it under System Settings → Privacy & Security → Microphone.
- **Input Monitoring**, so the global hotkey works while another app has focus. Add your terminal under System Settings → Privacy & Security → Input Monitoring, then restart the terminal. Without it the hotkey does nothing and no error appears.

## Linux and Windows notes

- Linux: the global hotkey is read with the X11 libraries (libuiohook). If the hotkey does nothing on your desktop, try an X11 session.
- Windows: no extra permission. Some security software flags any program that watches the keyboard; the hook here only compares key codes against your hotkey.

## Where the pieces come from

| Piece | Package | License |
|---|---|---|
| Speech recognition | `sherpa-onnx-node` 2.0.4 with the NVIDIA Parakeet TDT 0.6b v3 int8 model | Apache-2.0 (model below) |
| Microphone | `decibri` 5.8.0 | Apache-2.0 |
| Global hotkey | `uiohook-napi` 1.5.5 | MIT |

All three ship prebuilt binaries. They are installed with `npm ci` from a lockfile shipped with clawdcursor, so every sub-package is pinned and npm checks its integrity hash, with install scripts turned off.

Model attribution: speech recognition uses [NVIDIA Parakeet TDT 0.6b v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA, licensed [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) (license as stated on the model card), converted to ONNX int8 by the [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) project.
