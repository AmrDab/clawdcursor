import { describe, it, expect, vi } from 'vitest';
import { createLink, type Wire } from '../src/voice/link';

const TOKEN = 'k'.repeat(64);
function wire() {
  const sent: [string, Record<string, unknown>][] = [];
  let incoming: (m: string, p: Record<string, unknown>) => void = () => {};
  const w: Wire = { notify: (m, p) => { sent.push([m, p]); }, onNotification: fn => { incoming = fn; } };
  return { w, sent, push: (m: string, p: Record<string, unknown>) => incoming(m, p) };
}

describe('the realtime link', () => {
  it('every message out carries the token', () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.pill('listening'); link.level(0.5); link.lines([{ t: 'On it.' }]); link.answer(4, { choice: 1 }); link.answer(4, { resume: true });
    expect(x.sent).toEqual([
      ['realtime/pill', { token: TOKEN, state: 'listening' }],
      ['realtime/level', { token: TOKEN, v: 0.5 }],
      ['realtime/lines', { token: TOKEN, lines: [{ t: 'On it.' }] }],
      ['realtime/answer', { token: TOKEN, id: 4, choice: 1 }],
      ['realtime/answer', { token: TOKEN, id: 4, resume: true }],
    ]);
  });
  it('a card, its end and a step come in with the token; the same without it or with another is ignored', () => {
    const x = wire();
    const link = createLink(x.w, TOKEN);
    link.onCard = vi.fn(); link.onCardEnd = vi.fn(); link.onStep = vi.fn();
    x.push('realtime/card', { token: TOKEN, id: 2, message: 'Send it?', choices: ['Yes, send it', 'No'] });
    x.push('realtime/card', { token: 'z'.repeat(64), id: 3, message: 'forged' });
    x.push('realtime/card', { id: 4, message: 'no token' });
    x.push('realtime/step', { token: TOKEN, text: 'Typing in Edge' });
    x.push('realtime/step', { token: 'nope', text: 'forged step' });
    x.push('realtime/cardEnd', { token: TOKEN, id: 2 });
    x.push('notifications/progress', { token: TOKEN });
    expect(link.onCard).toHaveBeenCalledTimes(1);
    expect(link.onCard).toHaveBeenCalledWith({ id: 2, message: 'Send it?', choices: ['Yes, send it', 'No'] });
    expect(link.onStep).toHaveBeenCalledWith('Typing in Edge');
    expect(link.onStep).toHaveBeenCalledTimes(1);
    expect(link.onCardEnd).toHaveBeenCalledWith(2);
  });
});
