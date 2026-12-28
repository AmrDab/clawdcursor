/**
 * Realtime's side of the channel to its own clawdcursor server (core/realtime-link.ts documents the messages): the pill's
 * state, the mic level, the thread under the pill and the answer to a card (and its words so far) go out; a card going up or
 * down and clawdcursor's step text come back.
 * Every message carries this run's token. One that comes back with another is ignored.
 */
import { timingSafeEqual } from 'crypto';
import type { Menu } from './menu';

export type PillState = 'idle' | 'listening' | 'transcribing' | 'working' | 'dormant';
export interface PillLine { t: string; d?: boolean }
export interface CardInfo { id: number; message: string; choices?: string[]; input?: boolean }
export type CardAnswer = { choice: number } | { reply: string } | { resume: true } | { end: true };

/** What the link needs from the connection to the server. */
export interface Wire {
  notify(method: string, params: Record<string, unknown>): void;
  onNotification(fn: (method: string, params: Record<string, unknown>) => void): void;
}

export interface Link {
  pill(state: PillState): void;
  level(v: number): void;
  lines(lines: PillLine[]): void;
  answer(id: number, a: CardAnswer): void;
  /** What the person has said so far in answer to this card: the card shows it in its text box until the answer is sent. */
  draft?(id: number, text: string): void;
  /** A line of realtime's own on this card, in place of its title ("Was that a yes?"); an empty one puts the title back. */
  note?(id: number, text: string): void;
  /** The pill's right-click menu. */
  menu(menu: Menu): void;
  /** Handlers, set by the session. */
  onCard?: (card: CardInfo) => void;
  onCardEnd?: (id: number) => void;
  onStep?: (text: string) => void;
  /** A row chosen on the pill's menu (its id), and the person's Pause going on or off. */
  onChoose?: (id: string) => void;
  onHeld?: (on: boolean) => void;
  /** The pill's play button: listen now, as for a tap of the hotkey. */
  onListen?: () => void;
  /** Put up a card of realtime's own (core's pause card, answered by click or voice): the choice picked, or null when it was ended. */
  ask?(message: string, choices: string[]): Promise<string | null>;
  /** Say the last pill state and lines again (the server was restarted and has forgotten them). */
  resend?(): void;
  /** A request was stopped, or its agent is gone: the card it asked comes down, and no answer kept for it reaches the next request. */
  requestEnd?(): void;
}

const same = (a: unknown, b: string): boolean => {
  if (typeof a !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);   // bytes: a non-ASCII string of the same length would make timingSafeEqual throw
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createLink(wire: Wire, token: string): Link {
  const send = (method: string, params: Record<string, unknown>) => wire.notify(`realtime/${method}`, { token, ...params });
  let lastPill: PillState | null = null;
  let lastLines: PillLine[] | null = null;
  let lastMenu: Menu | null = null;
  let refs = 0;
  const asks = new Map<number, (choice: string | null) => void>();
  const link: Link = {
    ask: (message, choices) => new Promise(res => { const ref = ++refs; asks.set(ref, res); send('ask', { ref, message, choices }); }),
    pill: state => { lastPill = state; send('pill', { state }); },
    level: v => send('level', { v }),
    lines: lines => { lastLines = lines; send('lines', { lines }); },
    menu: menu => { lastMenu = menu; send('menu', { menu }); },
    resend: () => { if (lastPill) send('pill', { state: lastPill }); if (lastLines) send('lines', { lines: lastLines }); if (lastMenu) send('menu', { menu: lastMenu }); },
    answer: (id, a) => send('answer', { id, ...a }),
    draft: (id, text) => send('draft', { id, text }),
    note: (id, text) => send('note', { id, text }),
    requestEnd: () => send('requestEnd', {}),
  };
  wire.onNotification((method, p) => {
    if (!method.startsWith('realtime/') || !same(p?.token, token)) return;
    const kind = method.slice('realtime/'.length);
    if (kind === 'card' && Number.isInteger(p.id) && typeof p.message === 'string') {
      link.onCard?.({ id: p.id as number, message: p.message, ...(Array.isArray(p.choices) ? { choices: p.choices.filter((c): c is string => typeof c === 'string') } : {}), ...(p.input ? { input: true } : {}) });
    } else if (kind === 'cardEnd' && Number.isInteger(p.id)) link.onCardEnd?.(p.id as number);
    else if (kind === 'step' && typeof p.text === 'string') link.onStep?.(p.text);
    else if (kind === 'choose' && typeof p.id === 'string') link.onChoose?.(p.id);
    else if (kind === 'listen') link.onListen?.();
    else if (kind === 'held' && typeof p.on === 'boolean') link.onHeld?.(p.on);
    else if (kind === 'asked' && Number.isInteger(p.ref)) { const r = asks.get(p.ref as number); asks.delete(p.ref as number); r?.(typeof p.choice === 'string' ? p.choice : null); }
  });
  return link;
}

/**
 * The link of a server that is still starting: what the session says meanwhile is kept (the last pill state and thread) and
 * sent when the server is up; level and answers need a live server and are dropped until then. `ready` may resolve to
 * undefined (no channel): everything is then dropped.
 */
export function deferredLink(ready: Promise<Link | undefined>): Link {
  let real: Link | undefined;
  let pillLast: PillState | undefined;
  let linesLast: PillLine[] | undefined;
  let menuLast: Menu | undefined;
  const handlers: Pick<Link, 'onCard' | 'onCardEnd' | 'onStep' | 'onChoose' | 'onHeld' | 'onListen'> = {};
  const link: Link = {
    pill: s => { pillLast = s; real?.pill(s); },
    level: v => real?.level(v),
    lines: l => { linesLast = l; real?.lines(l); },
    answer: (id, a) => real?.answer(id, a),
    draft: (id, text) => real?.draft?.(id, text),
    note: (id, text) => real?.note?.(id, text),
    menu: m => { menuLast = m; real?.menu(m); },
    ask: (m, c) => (real?.ask ? real.ask(m, c) : Promise.resolve(null)),
    requestEnd: () => real?.requestEnd?.(),
    set onChoose(fn) { handlers.onChoose = fn; if (real) real.onChoose = fn; },
    get onChoose() { return handlers.onChoose; },
    set onListen(fn) { handlers.onListen = fn; if (real) real.onListen = fn; },
    get onListen() { return handlers.onListen; },
    set onHeld(fn) { handlers.onHeld = fn; if (real) real.onHeld = fn; },
    get onHeld() { return handlers.onHeld; },
    set onCard(fn) { handlers.onCard = fn; if (real) real.onCard = fn; },
    get onCard() { return handlers.onCard; },
    set onCardEnd(fn) { handlers.onCardEnd = fn; if (real) real.onCardEnd = fn; },
    get onCardEnd() { return handlers.onCardEnd; },
    set onStep(fn) { handlers.onStep = fn; if (real) real.onStep = fn; },
    get onStep() { return handlers.onStep; },
  };
  void ready.then(r => {
    if (!r) return;
    real = r;
    real.onCard = handlers.onCard; real.onCardEnd = handlers.onCardEnd; real.onStep = handlers.onStep;
    real.onChoose = handlers.onChoose; real.onHeld = handlers.onHeld; real.onListen = handlers.onListen;
    if (pillLast) r.pill(pillLast);
    if (linesLast) r.lines(linesLast);
    if (menuLast) r.menu(menuLast);
  }, () => { /* no server: no pill */ });
  return link;
}
