/**
 * The channel between `clawdcursor realtime` and the clawdcursor server it started (and only that one). It rides the stdio
 * link the two already share: custom MCP notifications named `realtime/...`, so there is no port and nothing for another
 * program to connect to.
 *
 * It is on only when this server was started by a realtime run: CLAWDCURSOR_RUN_ID is set and so is CLAWDCURSOR_RT_TOKEN
 * (32+ characters, made by that run and put in this server's environment alone: never in the agent's environment, prompt
 * or MCP config). A message must carry that token; anything else is dropped. The agent reaches this server through
 * realtime's HTTP bridge, which relays tool calls only (never notifications), so it cannot send these.
 *
 *                      realtime/menu   {token, menu}                  the pill's right-click menu (banner.ts sanitizes it)
 *   realtime -> core   realtime/pill   {token, state}                 idle | listening | transcribing | working | dormant
 *                      realtime/level  {token, v}                     0..1
 *                      realtime/lines  {token, lines: [{t, d}]}       the thread under the pill
 *                      realtime/answer {token, id, choice?|reply?|resume?|end?}   the person's voice answer to a card
 *                      realtime/draft  {token, id, text}              ...and its words so far, shown in the card's text box until it is sent
 *                      realtime/note   {token, id, text}              a line of realtime's own on that card, in place of its title ("" puts the title back)
 *                      realtime/ask    {token, ref, message, choices}   put up a card of realtime's own (the menu's Send report)
 *                      realtime/requestEnd {token}                   a request was stopped: its card comes down, and no answer kept for it reaches the next request
 *   core -> realtime   realtime/choose {token, id}                    a row of that menu was chosen on the pill (stop, pause and resume are done here, as the pill's buttons do)
 *                      realtime/asked  {token, ref, choice}           ...and what was picked (a string of choices), or null when it was ended
 *                      realtime/listen {token}                        the pill's play button: listen now, as for a tap of the hotkey
 *                      realtime/held   {token, on}                    the person's Pause went on or off
 *   core -> realtime   realtime/card   {token, id, message, choices?, input?}  a card went up
 *                      realtime/cardEnd {token, id}                   ...and came down
 *                      realtime/step   {token, text}                  what clawdcursor is doing now ("Typing in Edge")
 */
import { timingSafeEqual } from 'crypto';
import { controlBanner } from './banner';
import { pauseGate } from './pause-gate';
import type { PauseInfo } from './pause-gate';

export const RT_PREFIX = 'realtime/';
export const RT_TOKEN_ENV = 'CLAWDCURSOR_RT_TOKEN';
const MIN_TOKEN = 32;

/** What realtime may drive. */
export interface RealtimeTarget {
  mic(state: string): void;
  level(v: number): void;
  lines(lines: { t: string; d?: boolean }[]): void;
  menu(menu: unknown): void;
  /** The card with this id (the one pending now) answered by the person's voice; false when it is gone or the answer is unusable. */
  answer(id: number, a: { choice?: number; reply?: string; resume?: boolean; end?: boolean }): boolean;
  /** What the person has said so far in answer to the card with this id, for its text box; false when that card is gone or has no box. */
  draft?(id: number, text: string): boolean;
  /** A line of realtime's own on the card with this id, in place of its title; empty puts the title back. False when that card is gone. */
  note?(id: number, text: string): boolean;
  /** A card of realtime's own: the choice picked (by click or by voice), null when it was ended or none could be shown. */
  ask?(message: string, choices: string[]): Promise<string | null>;
  /** A request was stopped and its agent is gone: what it asked the person is withdrawn (pause-gate.ts withdrawOwned). */
  requestEnd?(): void;
}

/** The token for this server, or null: not started by a realtime run. */
export function realtimeToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const t = env[RT_TOKEN_ENV];
  return env.CLAWDCURSOR_RUN_ID && typeof t === 'string' && t.length >= MIN_TOKEN ? t : null;
}

function sameToken(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** One notification from the client. True when it was a valid realtime message and was acted on. */
export function handleRealtimeNotification(n: { method?: unknown; params?: unknown }, token: string, target: RealtimeTarget, reply?: (method: string, params: Record<string, unknown>) => void): boolean {
  if (typeof n.method !== 'string' || !n.method.startsWith(RT_PREFIX)) return false;
  const p = (n.params ?? {}) as Record<string, unknown>;
  if (!sameToken(p.token, token)) return false;
  switch (n.method.slice(RT_PREFIX.length)) {
    case 'pill': if (typeof p.state !== 'string') return false; target.mic(p.state); return true;
    case 'level': if (typeof p.v !== 'number') return false; target.level(p.v); return true;
    case 'lines': {
      if (!Array.isArray(p.lines)) return false;
      const lines = p.lines.filter((l): l is { t: string; d?: boolean } => !!l && typeof (l as { t?: unknown }).t === 'string');
      target.lines(lines.map(l => ({ t: l.t, d: l.d === true })));
      return true;
    }
    case 'menu': if (!p.menu || typeof p.menu !== 'object') return false; target.menu(p.menu); return true;
    case 'answer': {
      if (!Number.isInteger(p.id)) return false;
      const a: { choice?: number; reply?: string; resume?: boolean; end?: boolean } = {};
      if (Number.isInteger(p.choice)) a.choice = p.choice as number;
      else if (typeof p.reply === 'string') a.reply = p.reply;
      else if (p.resume === true) a.resume = true;
      else if (p.end === true) a.end = true;
      else return false;
      return target.answer(p.id as number, a);
    }
    case 'requestEnd': if (!target.requestEnd) return false; target.requestEnd(); return true;
    case 'draft': return Number.isInteger(p.id) && typeof p.text === 'string' && !!target.draft?.(p.id as number, p.text);
    case 'note': return Number.isInteger(p.id) && typeof p.text === 'string' && !!target.note?.(p.id as number, p.text);
    case 'ask': {
      const choices = p.choices;
      if (!target.ask || !Number.isInteger(p.ref) || typeof p.message !== 'string' || !p.message || p.message.length > 400
        || !Array.isArray(choices) || choices.length < 2 || choices.length > 4 || !choices.every(c => typeof c === 'string' && c.length > 0 && c.length <= 40)) return false;
      const ref = p.ref as number;
      void target.ask(p.message, choices as string[]).catch(() => null).then(choice => reply?.('asked', { ref, choice }));
      return true;
    }
    default: return false;
  }
}

/** The real target: the pill, and the pause gate (a voice answer is the person's, not the pill's and never an agent's). */
export const bannerTarget: RealtimeTarget = {
  mic: s => controlBanner.realtimeMic(s),
  level: v => controlBanner.realtimeLevel(v),
  lines: l => controlBanner.realtimeLines(l),
  menu: m => { controlBanner.realtimeMenu(m); },
  async ask(message, choices) {
    if (pauseGate.current()) return null;   // one card at a time: another is up
    // The card is the plain pause card, Resume and End task (owner: no approve/deny buttons on the pill): Resume, or a spoken
    // yes, is the first choice; End task, a spoken no, a typed reply or no answer is none.
    const r = await pauseGate.requestWithReply({ message });
    return r.outcome === 'resumed' ? choices[0] : null;
  },
  draft(id, text) {
    return pauseGate.current()?.id === id && controlBanner.cardDraft(text);
  },
  note(id, text) {
    return pauseGate.current()?.id === id && controlBanner.cardNote(text);
  },
  requestEnd() { pauseGate.withdrawOwned(); },
  answer(id, a) {
    if (pauseGate.current()?.id !== id) return false;
    const r = a.choice !== undefined ? pauseGate.answer('choice', 'user', undefined, a.choice)
      : a.reply !== undefined ? pauseGate.answer('reply', 'user', a.reply)
      : pauseGate.answer(a.end ? 'end' : 'resume', 'user');
    return r.ok;
  },
};

interface NotifyingServer {
  server: {
    fallbackNotificationHandler?: (n: { method: string; params?: unknown }) => Promise<void>;
    notification(n: { method: string; params?: Record<string, unknown> }): Promise<void>;
  };
}

/**
 * Turn the link on for this MCP server when a realtime run started it. Returns whether it is on. `target` and `events` are
 * replaceable for tests.
 */
export function attachRealtimeLink(mcp: NotifyingServer, env: NodeJS.ProcessEnv = process.env, target: RealtimeTarget = bannerTarget): boolean {
  const token = realtimeToken(env);
  if (!token) return false;
  const tell = (method: string, params: Record<string, unknown>) => { void mcp.server.notification({ method: `${RT_PREFIX}${method}`, params: { token, ...params } }).catch(() => { /* the link is gone */ }); };
  mcp.server.fallbackNotificationHandler = async n => { handleRealtimeNotification(n, token, target, tell); };
  pauseGate.subscribe(e => {
    if (e.type === 'start') {
      const i: PauseInfo = e.info;
      tell('card', { id: i.id, message: i.message, ...(i.choices ? { choices: i.choices } : {}), ...(i.input ? { input: true } : {}) });
    } else tell('cardEnd', { id: e.id });
  });
  controlBanner.onActivity(text => tell('step', { text }));
  controlBanner.onMenuChoice(id => tell('choose', { id }));
  controlBanner.onListenClick(() => tell('listen', {}));
  controlBanner.onHeldChange(on => tell('held', { on }));
  return true;
}
