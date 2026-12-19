/**
 * Every number the agent is TOLD (tool descriptions, server instructions) that the code also enforces. One copy: the code
 * checks against these and the descriptions are built from them, and __tests__/stated-limits.test.ts fails if a text
 * names another number. A limit changed here changes both; a drawing batch that the cap refuses can not be advised again.
 */
/** Most steps one `batch` may hold; the drawing advice ("ONE batch") must fit a board's strokes in it. */
export const BATCH_MAX_STEPS = 40;
export const PAUSE_WAIT_DEFAULT_S = 45;   // under common 60 s MCP client timeouts
export const PAUSE_WAIT_MIN_S = 1;
export const PAUSE_WAIT_MAX_S = 50;
/** The pause card: options per question, one option's length, a text box's placeholder. */
export const MIN_CHOICES = 2;
export const MAX_CHOICES = 6;
export const MAX_CHOICE_LEN = 40;
export const MAX_PLACEHOLDER_LEN = 80;
export const CLICK_PATH_MAX_POINTS = 100;
export const CLICK_PATH_MAX_MS = 30_000;
export const CLICK_INTERVAL_DEFAULT_MS = 100;
export const CLICK_INTERVAL_MAX_MS = 5000;
export const KEY_REPEAT_MAX = 100;
export const WAIT_MIN_S = 0.1;
export const WAIT_MAX_S = 30;
export const WAIT_ELEMENT_DEFAULT_MS = 5000;
export const WAIT_ELEMENT_MAX_MS = 30_000;
