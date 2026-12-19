/**
 * Shortcut tools — expose the keyboard shortcuts database to MCP clients.
 *
 * Two tools:
 *   shortcuts_list    — query available shortcuts by category/context; an app or site with an app guide gets the guide
 *   shortcuts_execute — run a shortcut by intent (the intent as listed; a near miss is named, not run)
 *
 * The shortcuts database is src/shortcuts.ts; these tools let MCP clients use it
 * instead of knowing keyboard combos themselves.
 */

import * as os from 'os';
import {
  shortcutsFor,
  matchShortcuts,
  closestShortcut,
  resolveShortcutKey,
  type ShortcutCategory,
  type ShortcutDefinition,
} from '../shortcuts';
import type { ToolDefinition } from './types';
import { findGuide, termsOf } from '../core/guides/store';
import { renderGuide } from '../core/guides/render';

const VALID_CATEGORIES: ShortcutCategory[] = [
  'navigation', 'browser', 'editing', 'social', 'window', 'file', 'view', 'quick',
];

/**
 * Build a compact shortcut entry for the list response.
 * Includes the resolved key combo for the current platform.
 */
function formatShortcut(s: ShortcutDefinition, platform: NodeJS.Platform): object {
  return {
    id: s.id,
    category: s.category,
    description: s.description,
    intent: s.canonicalIntent,
    key: resolveShortcutKey(s, platform),
    context: s.contextHints?.length ? s.contextHints : undefined,
  };
}

export function getShortcutTools(): ToolDefinition[] {
  return [
    {
      name: 'shortcuts_list',
      description:
        'List available keyboard shortcuts. Filter by category (navigation, browser, editing, social, window, file, view, quick) and/or context (e.g. "reddit", "outlook"). Returns shortcut names, descriptions, and key combos for the current platform. Use this BEFORE reaching for mouse_scroll or mouse_click — there is often a faster keyboard shortcut.',
      parameters: {
        category: {
          type: 'string',
          description: `Filter by category: ${VALID_CATEGORIES.join(', ')}. Omit to list all.`,
          required: false,
          enum: VALID_CATEGORIES as unknown as string[],
        },
        context: {
          type: 'string',
          description: 'Filter by app context (e.g. "reddit", "outlook", "x.com"). Shows context-specific shortcuts that match. An app or site with an app guide (an app id, its name, a process name or a site) returns the guide: its shortcuts for this OS (* = hard to undo), workflows and tips.',
          required: false,
        },
        query: {
          type: 'string',
          description: 'Only the shortcuts whose name or keys contain these words (e.g. "bold", "next tab"). Use it on a big guide.',
          required: false,
        },
      },
      category: 'keyboard',
      safetyTier: 0,
      handler: async ({ category, context, query }) => {
        const platform = os.platform();
        if (context) {
          const guide = findGuide(termsOf(String(context)), undefined, platform);
          if (guide) return { text: renderGuide(guide, platform, typeof query === 'string' ? query : undefined) };
        }
        let filtered = shortcutsFor(platform);   // this OS's shortcuts only
        if (query) {
          const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
          filtered = filtered.filter(s => words.every(w => `${s.id} ${s.description} ${s.canonicalIntent}`.toLowerCase().includes(w)));
        }

        if (category) {
          filtered = filtered.filter(s => s.category === category);
        }

        if (context) {
          const ctx = context.toLowerCase();
          filtered = filtered.filter(s => {
            if (!s.contextHints?.length) return true;
            return s.contextHints.some(h => h.toLowerCase().includes(ctx) || ctx.includes(h.toLowerCase()));
          });
        } else {
          // When no context given, exclude context-specific shortcuts
          // (they'd be confusing without context — e.g. reddit "a" for upvote)
          filtered = filtered.filter(s => !s.contextHints?.length);
        }

        // Drop shortcuts that have NO key on this platform (e.g. macOS-only
        // entries like Hide-Others/App-Exposé resolve to "" on Windows/Linux),
        // and dedupe by id so a stray duplicate definition can't surface the
        // same shortcut twice (gauntlet F6).
        const seen = new Set<string>();
        const results = filtered
          .map(s => formatShortcut(s, platform) as { id: string; key: string })
          .filter(r => {
            if (!r.key || r.key.trim() === '') return false;
            if (seen.has(r.id)) return false;
            seen.add(r.id);
            return true;
          });

        if (results.length === 0) {
          return {
            text: `No shortcuts found${category ? ` in category "${category}"` : ''}${context ? ` for context "${context}"` : ''}. Available categories: ${VALID_CATEGORIES.join(', ')}`,
          };
        }

        return {
          text: JSON.stringify({
            platform,
            count: results.length,
            shortcuts: results,
            hint: 'Run a shortcut with the system compound: { action: "shortcuts_run", intent: "<intent>" }. Or press the key combo directly via computer.key.',
          }, null, 2),
        };
      },
    },

    {
      name: 'shortcuts_execute',
      description:
        'Execute a keyboard shortcut by describing what you want to do (e.g. "scroll down", "close tab", "upvote"). The intent must be one shortcuts_list gives (case, spacing and punctuation aside): a near miss runs nothing and names the closest intent. Provide context (active app name) for app-specific shortcuts like Reddit or Outlook.',
      parameters: {
        intent: {
          type: 'string',
          description: 'What you want to do (e.g. "scroll down", "new tab", "copy", "upvote", "reply to email")',
          required: true,
        },
        context: {
          type: 'string',
          description: 'Active app context for app-specific shortcuts (e.g. "reddit", "outlook"). Auto-detected from active window if omitted.',
          required: false,
        },
      },
      category: 'keyboard',
      safetyTier: 1,
      handler: async ({ intent, context }, ctx) => {
        await ctx.ensureInitialized();

        let contextHint = context ?? '';
        if (!contextHint) {
          try {
            const win = await ctx.a11y.getActiveWindow();
            if (win) {
              contextHint = `${win.processName ?? ''} ${win.title ?? ''}`;
            }
          } catch { /* non-fatal — proceed without context */ }
        }

        // Only an intent that IS a listed one (spacing and punctuation aside) presses keys: a one-letter miss used to run
        // the closest shortcut and report it done ("redo" for "undo", core/exact-names.ts).
        const found = matchShortcuts(intent, os.platform(), { contextHint });
        if (found.length > 1) {
          return {
            text: `"${intent}" names ${found.length} shortcuts here; nothing was pressed. Call again with one of: ${found.map(m => `"${m.canonicalIntent}" (${m.combo}, ${m.shortcut.description})`).join(', ')}.`,
            isError: true,
          };
        }
        const match = found[0];

        if (!match) {
          const closest = closestShortcut(intent, os.platform(), { contextHint });
          if (closest) {
            return {
              text: `No shortcut matched intent "${intent}"; nothing was pressed. Did you mean "${closest.intent}" (${closest.combo})? Call again with that intent to run it.`,
              isError: true,
            };
          }
          const suggestions = shortcutsFor(os.platform())
            .filter(s => !s.contextHints?.length || (contextHint && s.contextHints.some(h => contextHint.toLowerCase().includes(h.toLowerCase()))))
            .slice(0, 10)
            .map(s => `  • "${s.canonicalIntent}" → ${resolveShortcutKey(s, os.platform())} (${s.description})`);

          return {
            text: `No shortcut matched intent "${intent}". Try one of these:\n${suggestions.join('\n')}\n\nOr use key_press directly with a specific key combo.`,
            isError: true,
          };
        }

        const active = await ctx.a11y.getActiveWindow().catch(() => null);
        const activeInfo = active ? `[${active.processName}] "${active.title}"` : '(unknown)';

        await ctx.desktop.keyPress(match.combo);
        ctx.a11y.invalidateCache();

        return {
          text: JSON.stringify({
            executed: match.combo,
            intent: match.canonicalIntent,
            matched: match.matchedIntent,
            matchType: match.matchType,
            description: match.shortcut.description,
            window: activeInfo,
          }),
        };
      },
    },
  ];
}
