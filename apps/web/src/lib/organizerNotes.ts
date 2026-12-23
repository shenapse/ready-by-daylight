import { getCatalog, type LocalizedText, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import type { AnyRuleset } from '@rbd/core';

export interface OrganizerNote {
  key: string;
  source: 'killer' | 'group' | 'general';
  /** The killer or group it is about. Absent for general notes. */
  name?: string;
  text: string;
}

/** A hotfix can replace the general notes. That stays public even when the general rules are hidden. */
function getGeneralNotes(ruleset: AnyRuleset): LocalizedText | undefined {
  return ruleset.general?.notes ?? (ruleset.kind === 'public' ? ruleset.hotfix?.notes : undefined);
}

/** The notes that apply to a matchup, most specific first. Without a killer, only the general ones. */
export function getOrganizerNotes(
  ruleset: AnyRuleset,
  killerSlug: string | null,
  locale: string,
): OrganizerNote[] {
  const notes: OrganizerNote[] = [];
  const add = (note: Omit<OrganizerNote, 'text'>, value: LocalizedText | undefined) => {
    const text = resolveLocalizedText(value, locale)?.trim();
    if (text) notes.push({ ...note, text });
  };

  const killer = killerSlug ? ruleset.killers[killerSlug] : undefined;
  if (killerSlug && killer) {
    const entity = getCatalog().killers[killerSlug];
    add({ key: 'killer', source: 'killer', name: entity ? resolveEntityName(entity, locale) : killerSlug }, killer.notes);
    for (const group of ruleset.groups ?? []) {
      if (!group.killerSlugs.includes(killerSlug)) continue;
      const name = resolveLocalizedText(group.name, locale) || group.slug;
      add({ key: `group:${group.slug}`, source: 'group', name }, group.notes);
    }
  }
  add({ key: 'general', source: 'general' }, getGeneralNotes(ruleset));
  return notes;
}

/** Whether any matchup has notes, so that the layout can stay the same while the killer changes. */
export function hasOrganizerNotes(ruleset: AnyRuleset, locale: string): boolean {
  return [
    getGeneralNotes(ruleset),
    ...(ruleset.groups ?? []).map((group) => group.notes),
    ...Object.values(ruleset.killers).map((killer) => killer.notes),
  ].some((notes) => Boolean(resolveLocalizedText(notes, locale)?.trim()));
}
