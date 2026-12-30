import { type SavedSelection, toSavedSelection } from './crafterStorage';
import type { BalancingSelection } from './types';

/** Published rules, which others can open as well. A `versionTag` only names an older version. */
export type ShareTarget = Extract<SavedSelection, { kind: 'public' | 'event' }>;

/** The page that a link opens: the rules themselves, or the Build Crafter with them. */
export type ShareDestination = 'rules' | 'craft';

/** What a link to the rules in the Crafter names, or `null` where only this browser has them. */
export function shareTargetOf(selection: BalancingSelection): ShareTarget | null {
  const saved = toSavedSelection(selection);
  return saved?.kind === 'public' || saved?.kind === 'event' ? saved : null;
}

/** The router reads a bare `1.0` as the number 1, so a tag that looks like one is quoted, as the router itself does. */
function formatVersionParam(versionTag: string): string {
  try {
    JSON.parse(versionTag);
    return JSON.stringify(versionTag);
  } catch {
    return versionTag;
  }
}

/** The tag in `?v=`, with or without the quotes above. */
export function parseVersionParam(value: string | null): string | undefined {
  return value?.trim().replace(/^"(.*)"$/, '$1') || undefined;
}

/** The address of published rules. `scope` names the killer or group that the rules page opens on. */
export function shareUrl(origin: string, target: ShareTarget, destination: ShareDestination, scope?: string): string {
  const query: string[] = [];
  let path: string;
  if (target.kind === 'event') {
    path = `/e/${encodeURIComponent(target.eventId)}${destination === 'craft' ? '/craft' : ''}`;
  } else {
    const ruleset = `${encodeURIComponent(target.orgSlug)}/${encodeURIComponent(target.rulesetSlug)}`;
    path = destination === 'craft' ? '/' : `/rules/${ruleset}`;
    if (destination === 'craft') query.push(`ruleset=${ruleset}`);
    if (target.versionTag) query.push(`v=${encodeURIComponent(formatVersionParam(target.versionTag))}`);
  }
  if (destination === 'rules' && scope) query.push(`scope=${encodeURIComponent(scope)}`);
  return `${origin}${path}${query.length > 0 ? `?${query.join('&')}` : ''}`;
}

/** Whether it worked: browsers may refuse, and have no clipboard at all on pages without HTTPS. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
