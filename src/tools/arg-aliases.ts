/**
 * Near-miss argument names: a name a model reaches for that can only mean one parameter of the tool it is calling.
 *
 * A batch step `computer drag_path` sent `points` for `path` failed with "missing required field(s): path", and the whole
 * batch had to be sent again (a drawing in Paint, 2.6.0). The call is read as it was meant instead.
 *
 * Kept short on purpose. A name is listed only when it cannot mean anything else for the tool that runs the call, and it is
 * taken only when that tool has the real parameter, has no parameter of the alias's own name, and the real name is not
 * given too (an alias never overrides the real name). Anything else stays what it was: an argument the action does not
 * take, reported and not acted on.
 *
 * Applied where a call enters, before the guards read its arguments (the MCP server, each batch step) and again in the
 * compound dispatcher, so every caller of a handler gets the same reading.
 */
import { getTool } from './registry';
import { COMPOUND_ROUTE_INDEX } from './compact-routes';
import type { ParameterDef } from './types';

interface ArgAlias { alias: string; real: string; when: (real: ParameterDef) => boolean }

export const ARG_ALIASES: readonly ArgAlias[] = [
  // A list of {x,y} points is `path`: click with path, drag, drag_path. Not where `path` is a file path (a string).
  { alias: 'points', real: 'path', when: def => def.type === 'array' },
];

/** The parameters of the tool that runs the call: for a compound, those of its action's delegate. */
function paramsOf(tool: string, action: string | undefined): Record<string, ParameterDef> | undefined {
  const routes = COMPOUND_ROUTE_INDEX[tool];
  if (!routes) return getTool(tool)?.parameters;
  const route = routes.find(r => r.action === action);
  // A route that renames the name itself (argRemap) already says what it means.
  if (!route || ARG_ALIASES.some(a => route.argRemap && (a.alias in route.argRemap || a.real in route.argRemap))) return undefined;
  return getTool(route.delegate)?.parameters;
}

const given = (v: unknown): boolean => v !== undefined && v !== null;

/** The call's arguments with each near-miss name read as the real one. The same object when there is nothing to read. */
export function withArgAliases(tool: string, action: string | undefined, args: Record<string, unknown>): Record<string, unknown> {
  if (!ARG_ALIASES.some(a => given(args[a.alias]))) return args;
  const params = paramsOf(tool, action);
  if (!params) return args;
  let out = args;
  for (const { alias, real, when } of ARG_ALIASES) {
    if (!given(args[alias]) || given(args[real]) || alias in params || !(real in params) || !when(params[real])) continue;
    out = { ...out, [real]: args[alias] };
    delete out[alias];
  }
  return out;
}
