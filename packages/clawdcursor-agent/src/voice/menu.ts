/**
 * The pill's right-click menu, built from what realtime knows (the protocol is core/banner.ts's sanitizeMenu): a header that says
 * what it is doing, the model to use, the voice settings, then Pause / Stop / Quit. Pure: the session hands in its state and
 * sends the result; a row the person chooses comes back as its id (session.ts applies it).
 */
import { CLAUDE_MODELS, modelLabel } from './config';

export type Item = { line: true } | { id: string; label: string; hint?: string; checked?: boolean; disabled?: boolean; fix?: boolean; children?: Item[] };
export interface Menu { title: string; state: string; kind: 'ok' | 'busy' | 'warn'; items: Item[] }

/** ok: usable; signin: installed but signed out; missing: not installed. */
export type AgentAvail = 'ok' | 'signin' | 'missing';
export interface MicInfo { index: number; name: string; isDefault: boolean }

/** A speech model in the menu: its words, whether it is in place, and what it weighs to download. */
export interface SpeechOption { id: string; label: string; hint: string; installed: boolean; size: number }

export interface MenuState {
  mode: 'idle' | 'listening' | 'dormant';
  /** The last step while a request runs ("Typing in Edge"), '' when none. */
  working: string | null;
  card: boolean;
  held: boolean;
  micLost: boolean;
  /** "Change hotkey" is waiting for the keys. */
  keyCapture: boolean;
  agent: 'claude' | 'codex';
  model?: string;
  avail: { claude: AgentAvail; codex: AgentAvail };
  /** The wake word is on (and works). */
  wakeOn: boolean;
  /** It can be switched on: the check has not said the PC is too slow, and there is a speech model to check with. */
  wakeCan: boolean;
  wakeTooSlow: boolean;
  hotkey: string;
  /** The speech models, most accurate first, and the one in use. */
  speech: SpeechOption[];
  speechCurrent: string;
  /** What is happening to the speech model, as the header says it ("Downloading speech model 45%"); null when nothing. */
  speechBusy: string | null;
  mics: MicInfo[];
  /** The microphone chosen by name; the system default when unset. */
  mic?: string;
  /** How many lessons realtime has saved (learn.ts); the row is left out when it is not known. */
  lessons?: number;
  /** The report can be sent (report.ts). */
  report?: boolean;
}

/** Most capable first (the owner's ranking), with a word on each. */
const RANK: { alias: string; hint: string }[] = [
  { alias: 'opus', hint: 'most capable' },
  { alias: 'sonnet', hint: 'balanced' },
  { alias: 'haiku', hint: 'fastest' },
];
export const CLAUDE_ALIASES = RANK.map(r => r.alias).filter(a => CLAUDE_MODELS.some(m => m.alias === a));

/** The model as the person reads it: "Opus 5.5", "Claude Code's default", "Codex default". */
export function modelText(agent: 'claude' | 'codex', model?: string): string {
  return model ? modelLabel(model) : agent === 'claude' ? "Claude Code's default" : 'Codex default';
}

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const NOT = { missing: 'not installed', signin: 'sign in first' } as const;

function modelRows(s: MenuState): Item[] {
  const here = (agent: 'claude' | 'codex', alias: string) => s.agent === agent && (s.model ?? 'default') === alias;
  const rows: Item[] = [];
  if (s.avail.claude === 'ok') {
    for (const a of CLAUDE_ALIASES) rows.push({ id: `model:claude:${a}`, label: modelLabel(a), hint: RANK.find(r => r.alias === a)!.hint, ...(here('claude', a) ? { checked: true } : {}) });
    rows.push({ id: 'model:claude:default', label: "Claude Code's default", ...(here('claude', 'default') ? { checked: true } : {}) });
  } else rows.push({ id: 'model:claude:default', label: 'Claude Code', hint: NOT[s.avail.claude], disabled: true });
  rows.push({ line: true });
  if (s.avail.codex === 'ok') rows.push({ id: 'model:codex:default', label: 'Codex default', ...(here('codex', 'default') ? { checked: true } : {}) });
  else rows.push({ id: 'model:codex:default', label: 'Codex', hint: NOT[s.avail.codex], disabled: true });
  return rows;
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/** An installed model is a row to choose; one that is not is its name and size, and under it the row that confirms the download. */
function speechRows(s: MenuState): Item[] {
  const rows: Item[] = [];
  for (const m of s.speech) {
    if (m.installed) rows.push({ id: `speech:${m.id}`, label: m.label, hint: m.hint, ...(m.id === s.speechCurrent ? { checked: true } : {}) });
    else rows.push({ id: `speech-info:${m.id}`, label: `${m.label} · ${megabytes(m.size)}`, hint: m.hint, disabled: true }, { id: `speech-get:${m.id}`, label: `Download ${megabytes(m.size)}` });
  }
  return rows;
}

function micRows(s: MenuState): Item[] {
  if (!s.mics.length) return [{ id: 'mic:none', label: 'No microphone found', disabled: true }];
  const chosen = s.mic !== undefined && s.mics.some(m => m.name === s.mic) ? s.mic : s.mics.find(m => m.isDefault)?.name;
  return s.mics.map(m => ({ id: `mic:${m.index}`, label: cut(m.name, 60), ...(m.isDefault ? { hint: 'default' } : {}), ...(m.name === chosen ? { checked: true } : {}) }));
}

/** The header: what realtime is doing, and how much it needs the person. */
function header(s: MenuState): Pick<Menu, 'state' | 'kind'> {
  if (s.keyCapture) return { state: 'Press the new hotkey (Esc cancels)', kind: 'busy' };
  if (s.micLost) return { state: 'Microphone lost', kind: 'warn' };
  if (s.card) return { state: 'Waiting for you', kind: 'busy' };
  if (s.held) return { state: 'Paused', kind: 'busy' };
  if (s.working !== null) return { state: cut(s.working ? `Working: ${s.working}` : 'Working', 60), kind: 'busy' };
  if (s.speechBusy) return { state: s.speechBusy, kind: 'busy' };
  if (s.mode === 'listening') return { state: 'Listening', kind: 'ok' };
  if (s.mode === 'dormant') return { state: s.wakeOn ? "Dormant · say 'hey realtime'" : `Dormant · tap ${s.hotkey}`, kind: 'ok' };
  return { state: 'Ready', kind: 'ok' };
}

export function buildMenu(s: MenuState): Menu {
  const items: Item[] = [];
  if (s.micLost) items.push({ id: 'fix:mic', label: 'Retry the microphone', fix: true }, { line: true });
  items.push(
    { id: 'model', label: 'Model', hint: cut(modelText(s.agent, s.model), 30), children: modelRows(s) },
    ...(s.speech.length ? [{ id: 'speech', label: 'Speech model', hint: cut(s.speech.find(m => m.id === s.speechCurrent)?.label ?? '', 30), children: speechRows(s) }] : []),
    { line: true },
    { id: 'wake:toggle', label: 'Wake word "hey realtime"', ...(s.wakeOn ? { checked: true } : {}), ...(!s.wakeCan ? { disabled: true, ...(s.wakeTooSlow ? { hint: 'PC too slow' } : {}) } : {}) },
    { id: 'mic', label: 'Microphone', children: micRows(s) },
    { id: 'hotkey:change', label: 'Change hotkey…', hint: cut(s.hotkey, 30) },
    ...(s.lessons !== undefined ? [{ id: 'lessons:open', label: `Lessons (${s.lessons})` }] : []),
    ...(s.report ? [{ id: 'report:send', label: 'Send report…' }] : []),
    { line: true },
    s.held ? { id: 'resume', label: 'Resume' } : { id: 'pause', label: 'Pause' },
    { id: 'stop', label: 'Stop' },
    { line: true },
    { id: 'quit', label: 'Quit realtime' },
  );
  return { title: 'clawdcursor realtime', ...header(s), items };
}
