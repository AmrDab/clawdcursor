/**
 * Pause and screenshot tools: hand the desktop to the user for a step only
 * they can do, resume a paused run, and capture the full screen.
 */

import { fenceImage } from '../core/fence';
import type { ToolDefinition } from './types';
import { setLastFrame, pixelsPerPoint } from '../platform/coord-scale';
import { pauseGate, parsePauseCard, pauseCallSignal } from '../core/pause-gate';
import { PAUSE_WAIT_DEFAULT_S, PAUSE_WAIT_MIN_S, PAUSE_WAIT_MAX_S, MIN_CHOICES, MAX_CHOICES, MAX_CHOICE_LEN, MAX_PLACEHOLDER_LEN } from '../core/stated-limits';
import { timeWait } from '../core/observability/steps';
import { promptSatisfies } from '../core/pause-text';
import { parseAssertions, checkAssertions, renderReport } from '../core/verify/assertions';
import { foreignOverlayState } from '../core/overlay-state';
import { ocrEngine } from '../platform/ocr-engine';

const PAUSE_WAIT_DEFAULT_MS = PAUSE_WAIT_DEFAULT_S * 1000;
const normMessage = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();


export function getAgentTools(): ToolDefinition[] {
  return [
    {
      name: 'pause_for_user',
      description:
        'Hand the desktop to the user for a step only they can do (sign in, a password or 2FA code, a CAPTCHA, a choice only they can make, a step your own rules won\'t let you take such as creating an account, downloading a private key or entering a secret, a plan limit or upgrade wall — never click Upgrade / Subscribe yourself) instead of stopping, turning the task down or asking them to come back to this chat. ' +
        'This prompt is the only way to hand the user a step: never end your reply with steps for them to do on this computer; do those yourself. ' +
        'Ask for that ONE step only — e.g. "Sign in to Glama" — and do everything before and after it yourself (navigating, filling forms, clicking through): keep the user on screen as briefly as possible. ' +
        'A step your rules forbid is handed over as wide as your rules draw it; do the rest they allow. When a secret must go into a field or a terminal prompt, put the cursor there and ask only for the paste ("Paste your app-specific password into the Terminal, press Enter, then click Resume"), naming where it goes: never into the prompt\'s own reply box, whose text reaches you; afterwards pass the saved key\'s file path or keychain profile name, never the secret. ' +
        'For a sign-in, a code or a CAPTCHA, pass `done_when` (what shows once their step is done, e.g. [{"type":"element_exists","name":"Sign out"}]) so the prompt clears and you continue the moment they finish, with no Resume click; it must be false now, and must not be text the prompt itself shows (your message, Resume / End task). ' +
        'Types and their fields: element_exists {name}, element_value_contains {name, value}, window_title_contains {value}, app_running {name}, file_exists {path}, ocr_contains {value}. ' +
        'Never use done_when for a confirmation or a choice: a page can make it true by itself, so only the user\'s click counts there. ' +
        'Shows an on-screen prompt: your message, Resume / End task. ' +
        'While you are driving the desktop, the user is watching the screen, not your chat: ask them on this prompt (use `choices` when there are options), not in your own chat. ' +
        'A question goes in `message`, with `choices` (' + MIN_CHOICES + '-' + MAX_CHOICES + ' short options, one button each) and/or `input` (a text box): a pick comes back as {status:"replied", choice:"<exact option text>"}, typed text as {status:"replied", reply}. Only the user on screen can pick or type. ' +
        'Use it too before an irreversible action the user did not ask for (sending, deleting, paying, closing unsaved work): ask, then follow their answer. Never ask for a password or secret on it. ' +
        'BOUNDED: waits up to `timeout` seconds (default ' + PAUSE_WAIT_DEFAULT_S + '). {status:"waiting"} → the user is still busy: re-call with the SAME message, choices and input to keep waiting (re-attaches, the prompt stays up). ' +
        '{status:"resumed"} → re-read the screen, then continue the task. {status:"ended"} → the user stopped it: report back.',
      parameters: {
        message: { type: 'string', description: 'The one thing only the user can do, short, e.g. "Sign in to GitHub", or the question when you pass choices / input. Say "then click Resume" only for a step they do themselves, and not with done_when, choices or input. This is how the user gets a step, never a list of steps at the end of your reply: do every other step yourself.', required: true },
        choices: {
          type: 'array',
          description: 'A question\'s options: ' + MIN_CHOICES + '-' + MAX_CHOICES + ' distinct one-line strings, each at most ' + MAX_CHOICE_LEN + ' characters, one button each. Not with done_when.',
          required: false,
          items: { type: 'string' },
        },
        input: {
          type: 'object',
          description: 'A text box on the prompt ("Don\'t type passwords here"): placeholder (a hint, at most ' + MAX_PLACEHOLDER_LEN + ' characters), multiline (a longer answer). Not with done_when.',
          required: false,
          properties: {
            placeholder: { type: 'string' },
            multiline: { type: 'boolean' },
          },
        },
        done_when: {
          type: 'array',
          description: 'Optional, for sign-in / code / CAPTCHA steps: conditions that become true once the user has done their step. Each is {type, fields}: element_exists {name}; element_value_contains {name, value}; window_title_contains {value} (any open window); app_running {name}; file_exists {path}; ocr_contains {value}. Example: [{"type":"element_exists","name":"Sign out"}]. It must be false now (rejected if already true), and must not be text the prompt itself shows (your message, Resume / End task). Checked every 1.5 s (ocr_contains: 5 s); when all hold, the pause resumes by itself. Set on the first call; a re-call keeps the first one.',
          required: false,
          items: { type: 'object', properties: { type: { type: 'string' }, name: { type: 'string' }, value: { type: 'string' }, path: { type: 'string' } }, required: ['type'] },
        },
        timeout: { type: 'number', description: 'Max seconds to wait for the answer before returning {status:"waiting"} (default 45, clamped 1–50). The prompt stays up.', required: false },
      },
      category: 'orchestration',
      safetyTier: 0,
      handler: async ({ message, timeout, done_when, choices, input }, ctx) => {
        const text = String(message ?? '').trim();
        if (!text) return { text: 'pause_for_user: `message` is required (what the user should do).', isError: true };
        const card = parsePauseCard(choices, input);
        if ('error' in card) return { text: `pause_for_user: ${card.error}`, isError: true };
        const asking = !!(card.choices || card.input);
        if (asking && done_when !== undefined && done_when !== null) {
          return { text: 'pause_for_user: done_when cannot be combined with `choices` / `input`: a question is answered only by the user\'s click or text, never by what shows on screen.', isError: true };
        }
        if (!(await pauseGate.whenAvailable())) {
          return {
            text: 'pause_for_user: no on-screen prompt is available on this machine (the overlay is off: --no-banner, CLAWD_NO_BANNER, CLAWD_NO_PAUSE, or not supported on this OS yet). Ask the user in your own chat instead.',
            isError: true,
          };
        }
        // The message alone is the key: a re-call that words its options differently (or drops them) is still the same
        // question and re-attaches to the card on screen, whose own options stay.
        const key = `mcp:${normMessage(text)}`;
        // Another pause is on screen: do not queue this one behind it. Queued prompts surfaced one after another later,
        // long after anyone needed them (macOS run: ~90 stale prompts). Same message = re-attach (below).
        // Another clawdcursor process's pause counts too: a second prompt on top of the user's is never shown.
        const foreign = foreignOverlayState();
        const onScreen = pauseGate.current() ?? (foreign.paused ? { message: `a pause shown by clawdcursor process ${foreign.pausedBy ?? '?'}` } : null);
        if (onScreen && !pauseGate.continues(key)) {
          return {
            text: JSON.stringify({
              status: 'busy',
              waitingFor: onScreen.message,
              ...(pauseGate.current()?.choices ? { choices: pauseGate.current()!.choices } : {}),
              ...(pauseGate.current()?.input ? { input: pauseGate.current()!.input } : {}),
              next: !pauseGate.current()
                ? 'Another clawdcursor process has a pause on screen for the user. Wait until it has been answered, then ask again if you still need to.'
                : 'Another pause is already on screen. Wait for it (re-call pause_for_user with ITS message), or have it answered first; then ask again if you still need to.',
            }),
          };
        }
        // done_when: the pause ends by itself once the user's step shows on screen. Only for a NEW pause — a re-call
        // re-attaches to the one on screen and keeps its check (checking again here would call a just-finished step
        // "already true" and start a second prompt).
        let doneWhen: (() => Promise<boolean>) | undefined;
        let donePollMs: number | undefined;
        if (done_when !== undefined && done_when !== null && !pauseGate.continues(key)) {
          const parsed = parseAssertions(done_when);
          if ('error' in parsed) return { text: `pause_for_user: done_when rejected: ${parsed.error}`, isError: true };
          // The prompt shows the message and its own labels and buttons; OCR or a find by name would hit them there at once.
          const selfMatch = parsed.assertions.map(a => promptSatisfies(text, a as { type: string; value?: string; name?: string })).find(Boolean);
          if (selfMatch) {
            return { text: `pause_for_user: done_when rejected: "${selfMatch}" is shown by the prompt itself (your message or its buttons) — the check would find it there at once. Use something that only appears once the user is done.`, isError: true };
          }
          const platform = ctx?.platform;
          if (!platform) return { text: 'pause_for_user: done_when needs the desktop platform, which is not available here.', isError: true };
          const deps = { adapter: platform, ocrText: async () => (await ocrEngine().recognizeScreen()).fullText ?? '' };
          const now = await checkAssertions(parsed.assertions, deps);
          if (now.ok) {
            return {
              text: `pause_for_user: done_when is already true, so the pause would end at once. Pick conditions that only become true after the user's step (e.g. an element that appears once they are signed in):\n${renderReport(now)}`,
              isError: true,
            };
          }
          doneWhen = async () => (await checkAssertions(parsed.assertions, deps)).ok;
          // A screenshot + OCR per check is heavy; the rest are accessibility / file reads.
          if (parsed.assertions.some(a => a.type === 'ocr_contains')) donePollMs = 5_000;
        }
        const sec = Number(timeout);
        const boundMs = Math.min(PAUSE_WAIT_MAX_S * 1000, Math.max(PAUSE_WAIT_MIN_S * 1000, Number.isFinite(sec) && sec > 0 ? sec * 1000 : PAUSE_WAIT_DEFAULT_MS));
        let timer: ReturnType<typeof setTimeout> | undefined;
        // A request still QUEUED (behind another pause, ours or another process's) when this call returns has no one
        // waiting for it: cancel it, or it would surface later as a stale prompt. One already on screen is never cancelled.
        const queued = new AbortController();
        // This call stops waiting when its bound runs out or the host cancels it; the card stays, and what the user
        // answers after that reaches the session on its next call (pause-gate.ts takeSettled).
        const detach = new AbortController();
        const hostCancel = pauseCallSignal();
        const result = await timeWait(() => Promise.race([
          pauseGate.requestWithReply({ message: text, key, doneWhen, donePollMs, ...card }, { signal: queued.signal, detach: detach.signal }),
          new Promise<null>(r => {
            const stop = () => { detach.abort(); r(null); };
            timer = setTimeout(stop, boundMs);
            if (hostCancel?.aborted) stop(); else hostCancel?.addEventListener('abort', stop, { once: true });
          }),
        ]));
        clearTimeout(timer);
        detach.abort();
        if (result === null && !pauseGate.continues(key)) {
          queued.abort();
          return {
            text: JSON.stringify({
              status: 'busy',
              waitingFor: pauseGate.current()?.message ?? 'a pause shown by another clawdcursor process',
              next: 'Another pause came up first and is still on screen, so yours was not shown. Ask again once it has been answered, if you still need to.',
            }),
          };
        }
        const outcome = result?.outcome ?? null;
        if (outcome === null) {
          pauseGate.markWaiting(key); // only a caller told "waiting" gets the outcome handed over
          const since = pauseGate.current()?.since;
          return {
            text: JSON.stringify({
              status: 'waiting',
              waitingFor: text,
              ...(since ? { waitedSec: Math.round((Date.now() - since) / 1000) } : {}),
              // Hetzner sign-up, 2026-11-18: told only "re-call", an agent counted three waits as "unanswered" and quit mid-form.
              next: 'Re-call pause_for_user with the SAME message to keep waiting; the card stays up. The user has not answered yet: they may still be doing it, and a sign-up, a payment form or an emailed code can take several minutes, so re-call as many times as it takes: a waiting reply is not a refusal. The user ends the pause themselves (Resume, or End task if they will not do it). Do not give up, end the task or act on the desktop meanwhile. If you do call something else, the answer on the card still reaches you on that next call.',
            }),
          };
        }
        pauseGate.forget(key);
        if (outcome === 'replied' && result?.choice !== undefined) {
          return {
            text: JSON.stringify({
              status: 'replied',
              choice: result.choice,
              next: 'The user picked this option on the prompt. It is their answer to your question: follow it, and nothing beyond what it covers. Read the screen again before acting.',
            }),
          };
        }
        if (outcome === 'replied') {
          return {
            text: JSON.stringify({
              status: 'replied',
              reply: result?.reply ?? '',
              next: 'The user typed or said this on the prompt instead of clicking Resume or picking an option. It is the user speaking to you: follow it — it may answer your question, give what you asked for, or change the plan. If it still needs the user on screen, pause again with a clearer request. Read the screen again before acting.',
            }),
          };
        }
        if (outcome === 'resumed' || outcome === 'resumed_unverified') {
          return {
            text: JSON.stringify({
              status: 'resumed',
              // A detected resume is screen state a page can write, never the user's confirmation.
              confirmedByUser: outcome === 'resumed' && !result?.detected,
              ...(result?.detected ? { detected: true } : {}),
              next: result?.detected
                ? 'done_when came true, so the user\'s step looks done (observed on screen; not a confirmation by the user). Read the screen, check the step really took, then continue the task.'
                : outcome === 'resumed'
                ? 'The user finished and clicked Resume. The screen may have changed: read it again before acting, then continue the task.'
                : 'Resumed by an AI (resume_task), not by the user on screen: check the screen before assuming the step was done.',
            }),
          };
        }
        return {
          text: JSON.stringify({
            status: outcome === 'timeout' ? 'timed_out' : 'ended',
            next: outcome === 'timeout' ? 'Nobody answered the on-screen prompt. Stop and report back.' : 'The user clicked End task. Stop and report back.',
          }),
        };
      },
    },

    {
      name: 'resume_task',
      description:
        'Resume after a pause for the user when the user tells YOU they finished (normally they click Resume on screen).',
      parameters: {},
      category: 'orchestration',
      safetyTier: 1,
      handler: async () => {
        const p = pauseGate.current();
        if (!p) return { text: 'resume_task: nothing is paused.', isError: true };
        const r = pauseGate.answer('resume', 'agent'); // an AI resuming is never the user's on-screen confirmation
        if (!r.ok) return { text: `resume_task: ${r.error}`, isError: true };
        return { text: JSON.stringify({ resumed: true, was: p.message }) };
      },
    },

    {
      name: 'screenshot_full',
      description:
        'Capture the full primary display. Returns base64 image bytes plus a ' +
        '`format` field (`jpeg` by default, `png` if configured); the MCP ' +
        '`image.mimeType` is set to match. Equivalent to desktop_screenshot ' +
        'but returns the full frame unconditionally (no region cropping). ' +
        'Useful for the dashboard\'s /screenshot REST replacement.',
      parameters: {},
      category: 'perception',
      safetyTier: 0,
      handler: async (_params, ctx) => {
        try {
          await ctx.ensureInitialized();
          const frame = await ctx.desktop.captureForLLM();
          setLastFrame(null);   // image coords now refer to this primary capture
          const mimeType = frame.format === 'png' ? 'image/png' : 'image/jpeg';
          // The one capture path (core/fence.ts): under the test fence only the fenced window is shown.
          const boundsScale = pixelsPerPoint(Number((ctx.desktop as unknown as { dpiRatio?: number }).dpiRatio), process.platform);
          const image = await fenceImage(Buffer.isBuffer(frame.buffer) ? frame.buffer : Buffer.from(frame.buffer), mimeType,
            { originX: 0, originY: 0, scale: frame.scaleFactor, boundsScale });
          return {
            text: JSON.stringify({
              scaleFactor: frame.scaleFactor,
              llmWidth: frame.llmWidth,
              llmHeight: frame.llmHeight,
              format: frame.format,
            }),
            image,
          };
        } catch (err) {
          return { text: `Screenshot failed: ${(err as Error).message}`, isError: true };
        }
      },
    },
  ];
}
