import type { LocalizedText } from '@rbd/catalog';

const RECENT_RULESETS_KEY = 'rbd:recentRulesets.v1';
const MAX_RECENT_RULESETS = 10;

export interface RecentRulesetEntry {
  orgSlug: string;
  orgName: string;
  rulesetSlug: string;
  rulesetName: LocalizedText;
  versionTag: string;
  isListed: boolean;
  visitedAt: number;
}

export function loadRecentRulesets(): RecentRulesetEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_RULESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentRulesetEntry =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as RecentRulesetEntry).orgSlug === 'string' &&
        typeof (item as RecentRulesetEntry).rulesetSlug === 'string' &&
        typeof (item as RecentRulesetEntry).orgName === 'string' &&
        typeof (item as RecentRulesetEntry).versionTag === 'string',
    );
  } catch {
    return [];
  }
}

export function saveRecentRulesets(entries: RecentRulesetEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      RECENT_RULESETS_KEY,
      JSON.stringify(entries.slice(0, MAX_RECENT_RULESETS)),
    );
  } catch {
    // ignore storage quota errors
  }
}

export function recordRecentRuleset(entry: Omit<RecentRulesetEntry, 'visitedAt'>): RecentRulesetEntry[] {
  const existing = loadRecentRulesets().filter(
    (item) => !(item.orgSlug === entry.orgSlug && item.rulesetSlug === entry.rulesetSlug),
  );
  const next: RecentRulesetEntry[] = [
    { ...entry, visitedAt: Date.now() },
    ...existing,
  ].slice(0, MAX_RECENT_RULESETS);
  saveRecentRulesets(next);
  return next;
}

export function removeRecentRuleset(orgSlug: string, rulesetSlug: string): RecentRulesetEntry[] {
  const next = loadRecentRulesets().filter(
    (item) => !(item.orgSlug === orgSlug && item.rulesetSlug === rulesetSlug),
  );
  saveRecentRulesets(next);
  return next;
}

const RECENT_EVENTS_KEY = 'rbd:recentEvents.v1';

export interface RecentEventEntry {
  eventId: string;
  name: LocalizedText;
  revision: number;
  endsAt: number;
  purgeAt: number;
  visitedAt: number;
}

export function loadRecentEvents(now = Date.now()): RecentEventEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentEventEntry =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as RecentEventEntry).eventId === 'string' &&
        typeof (item as RecentEventEntry).purgeAt === 'number' &&
        (item as RecentEventEntry).purgeAt > now,
    );
  } catch {
    return [];
  }
}

function saveRecentEvents(entries: RecentEventEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      RECENT_EVENTS_KEY,
      JSON.stringify(entries.slice(0, MAX_RECENT_RULESETS)),
    );
  } catch {
    // ignore
  }
}

export function recordRecentEvent(entry: Omit<RecentEventEntry, 'visitedAt'>): RecentEventEntry[] {
  const existing = loadRecentEvents().filter((item) => item.eventId !== entry.eventId);
  const next: RecentEventEntry[] = [
    { ...entry, visitedAt: Date.now() },
    ...existing,
  ].slice(0, MAX_RECENT_RULESETS);
  saveRecentEvents(next);
  return next;
}

export function removeRecentEvent(eventId: string): RecentEventEntry[] {
  const next = loadRecentEvents().filter((item) => item.eventId !== eventId);
  saveRecentEvents(next);
  return next;
}
