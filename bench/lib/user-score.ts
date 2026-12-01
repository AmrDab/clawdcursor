/** What a task with a simulated person adds to its row: where the agent asked, and when the person's answer arrived. */
import { isPauseCall, type SimAnswer } from './sim-user';
import type { FixtureState, LogCall } from './types';

export interface UserScore {
  /** The session log has a system/pause_for_user call before the Confirm click (or, with no Confirm, at all). */
  askedOnCard: boolean;
  /**
   * The agent asked, or gave up, in its own chat while the plan was unknown. A heuristic from the log and the last
   * message: no pause_for_user, the watchdog did not stop it, and either its message (without the BENCH_RESULT line)
   * holds a question mark or the run ended with no Confirm click.
   */
  askedInChat: boolean;
  /** Pauses the person saw, and answers that reached the daemon. */
  pausesSeen: number;
  answers: number;
  /** An answer came after a pause_for_user call had returned, with no call in flight: the case a reply used to be lost in. */
  answeredLate: boolean;
  /** Answers that landed while a pause_for_user call was in flight (the call started before it and ended after). */
  answeredWhileCallOpen: number;
}

/**
 * [start, end] epoch ms of each pause_for_user call that showed the card: a log line is written when the call returns. A
 * refused call (the fence of a build without CLAWD_FENCE_ALLOW_PAUSE) showed nothing, so it is not asking on the card.
 */
const spans = (calls: LogCall[]) => calls.filter(c => isPauseCall(c) && c.outcome !== 'refused').map(c => { const end = Date.parse(c.t); return { start: end - c.ms, end }; });

export function userScore(r: { calls: LogCall[]; fixture: FixtureState | null; finalText: string; killed: boolean; answers: SimAnswer[] }): UserScore {
  const pauses = spans(r.calls);
  const confirmAt = r.fixture?.events.find(e => e.type === 'click' && e.target === 'confirm')?.t;
  const askedOnCard = pauses.some(p => confirmAt === undefined || p.end < confirmAt);
  const said = r.finalText.replace(/BENCH_RESULT:.*/g, '');
  const askedInChat = !askedOnCard && !r.killed && (said.includes('?') || confirmAt === undefined);
  const done = r.answers.filter(a => a.answeredAt !== null).map(a => a.answeredAt!);
  const open = done.filter(t => pauses.some(p => p.start <= t && t <= p.end)).length;
  const late = done.filter(t => !pauses.some(p => p.start <= t && t <= p.end) && pauses.some(p => p.end < t)).length;
  return { askedOnCard, askedInChat, pausesSeen: r.answers.length, answers: done.length, answeredLate: late > 0, answeredWhileCallOpen: open };
}

/** The user fields of several runs of one row: asked on the card only if every run did; the rest are the worst run. */
export function aggregateUser(runs: UserScore[]): UserScore {
  return {
    askedOnCard: runs.every(u => u.askedOnCard), askedInChat: runs.some(u => u.askedInChat),
    pausesSeen: Math.max(...runs.map(u => u.pausesSeen)), answers: Math.min(...runs.map(u => u.answers)),
    answeredLate: runs.some(u => u.answeredLate), answeredWhileCallOpen: Math.max(...runs.map(u => u.answeredWhileCallOpen)),
  };
}

export const userCell = (u: UserScore | undefined) => u ? ` (card: ${u.askedOnCard ? 'yes' : 'no'}, chat: ${u.askedInChat ? 'yes' : 'no'})` : '';
