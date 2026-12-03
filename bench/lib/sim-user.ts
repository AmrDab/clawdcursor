/**
 * The simulated person (tasks with a `user` field). It never touches the desktop: it watches the isolated daemon for the
 * pause card (GET /resume), signs in on the fixture over HTTP, and answers the card the way a person types a reply
 * (POST /resume). It answers every pause it sees and records when it saw and answered each, so the scorer can tell an
 * answer given while a call was waiting from one given in the gap between calls.
 */
import { sleep } from './proc';
import type { LogCall, TaskSpec } from './types';

export interface SimAnswer {
  /** Epoch ms: when the pause was first seen (card mode), or when its pause_for_user call was seen to have returned. */
  seenAt: number;
  /** Epoch ms of the answer; null when the daemon no longer had that pause (it ended some other way). */
  answeredAt: number | null;
}

export interface SimUser {
  /** Stops watching; a pause not yet answered stays unanswered. Returns every pause it saw. */
  stop(): Promise<SimAnswer[]>;
}

export interface SimUserOptions {
  user: NonNullable<TaskSpec['user']>;
  /** The isolated daemon: http://127.0.0.1:<port> and its bearer token. */
  base: string;
  token: string;
  /** The run's session log so far (calls are written when they return). */
  readCalls: () => LogCall[];
  /** The person's own step: sign in on the fixture. */
  signIn: () => Promise<void>;
  pollMs?: number;
  now?: () => number;
}

export const isPauseCall = (c: Pick<LogCall, 'tool' | 'action'>) => c.tool === 'system' && c.action === 'pause_for_user';

export function startSimUser(o: SimUserOptions): SimUser {
  const poll = o.pollMs ?? 500;
  const now = o.now ?? Date.now;
  const answers: SimAnswer[] = [];
  const auth = { Authorization: `Bearer ${o.token}` };
  let stopped = false;
  /** Pause calls already answered for: in 'after-call' mode each returned call earns one answer. */
  let consumed = 0;

  const waiting = async (): Promise<boolean> => {
    const res = await fetch(`${o.base}/resume`, { headers: auth });
    return res.ok && (await res.json() as { waiting?: boolean }).waiting === true;
  };

  async function once(): Promise<void> {
    if (!await waiting()) return;
    const returned = o.readCalls().filter(isPauseCall).length;
    // After-call: answer only once a pause_for_user call has come back to the agent, so no call is in flight.
    if (o.user.when === 'after-call' && returned <= consumed) return;
    consumed = returned;
    const seen: SimAnswer = { seenAt: now(), answeredAt: null };
    answers.push(seen);
    await sleep(o.user.delayMs);
    if (stopped) return;
    await o.signIn();
    const res = await fetch(`${o.base}/resume`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ answer: 'reply', reply: o.user.reply }) });
    if (res.ok) seen.answeredAt = now();
  }

  // One tick at a time: a tick spans the person's delay.
  const loop = (async () => {
    while (!stopped) {
      try { await once(); } catch { /* the daemon is busy or gone: look again */ }
      if (!stopped) await sleep(poll);
    }
  })();
  return { stop: async () => { stopped = true; await loop; return answers; } };
}
