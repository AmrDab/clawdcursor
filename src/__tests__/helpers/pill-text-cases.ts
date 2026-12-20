/**
 * Lines for the pill's thread, in every shape that has lost words before or could: long words, long lines, results of
 * several sentences, each kind of line. `w` is the slot's width and `l` the width of the "You:" label, in the units of
 * pill-text.ts testMeasure. Shared by pill-text.test.ts (the rule) and pill-text.system.test.ts (the shipped C# and Swift).
 */
export interface PillCase { name: string; t: string; w: number; l: number }

const LABEL = 28;   // testMeasure('You:')
const you = (name: string, said: string, w = 300): PillCase => ({ name, t: ` ${said}`, w, l: LABEL });   // the pill draws "You:" itself: the text after it starts with its space
const line = (name: string, t: string, w = 300): PillCase => ({ name, t, w, l: 0 });

export const PILL_CASES: PillCase[] = [
  line('a short ack', 'On it.'),
  line('a short step', 'Typing in Edge'),
  line('a step with a long app name', 'Pressing keys in Google Chrome Canary for Developers and Testers'),
  line('exactly one row', 'abcdefghij'.repeat(4), 280),
  line('one unit over a row', `${'abcdefghij'.repeat(4)}a`, 280),
  line('a one-sentence result', 'Opened Paint and drew a red horse on a new blank canvas.'),
  line('a result of several sentences', 'Sent the email to Dana. The attachment was 4 MB, so Outlook asked to share it as a link instead; I chose the link. An upgrade banner showed and I closed it. (certainty 95%)'),
  line('a result with a path', 'Saved the file as C:\\Users\\someone\\Documents\\Reports\\2026\\quarterly-report-final-v3.docx in your Documents folder.'),
  line('a long word alone', 'Pneumonoultramicroscopicsilicovolcanoconiosisandthensomemoretomakeitverylongindeed'),
  line('a long URL in a sentence', 'Opened https://example.com/a/very/long/path/that/goes/on/and/on/and/on/index.html?query=1&other=2 in Edge.'),
  line('wide letters', 'WWWW MMMM WWWW MMMM WWWW MMMM WWWW MMMM WWWW MMMM WWWW MMMM'),
  line('narrow letters', 'ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill ill'),
  line('double spaces', 'two  spaces   between    these words, and more of them so that the line has to wrap around'),
  line('an emoji in a long word', `${'a'.repeat(45)}\u{1F600}${'b'.repeat(45)}`),
  line('a narrow slot', 'The quick brown fox jumps over the lazy dog', 60),
  line('a slot one letter wide', 'tiny slot', 7),
  you('a short request', 'open paint'),
  you('the 17 words of the report', 'Just say hi, how are you? and send it to my brother and just show me the email.'),
  you('a long request', 'open the quarterly report in Word, change the title to Results for the fourth quarter, make the first table wider and then save it as a PDF on the desktop'),
  you('a first word too wide beside the label, fine on a row of its own', 'abcdefghijklmnopqrstuvwxyzabcdefghijklm and more', 290),
  you('a first word too wide for any row', `${'x'.repeat(60)} and more`),
  you('one word', 'Supercalifragilisticexpialidocious'),
  { name: 'only the label', t: '', w: 300, l: LABEL },
  { name: 'only the label and its space', t: ' ', w: 300, l: LABEL },
];
