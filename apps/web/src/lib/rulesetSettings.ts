import { type AnyRuleset, completeVisibility, exportFlags, type ExportPolicy, exportPolicyOf, type VisibilityPolicy } from '@rbd/core';
import type { RulesetLifecycleMode, RulesetSummaryItem } from './types';

/**
 * The ruleset whose settings are open: the one the address names, or else the first.
 * `isMissing` tells that the address names one the organization does not have.
 */
export function findSettingsRuleset<T extends { slug: string }>(
  rulesets: readonly T[],
  requested: unknown,
): { ruleset: T | null; isMissing: boolean } {
  // The router reads a slug of digits in a typed address as a number.
  const slug = typeof requested === 'string' || typeof requested === 'number' ? String(requested) : '';
  const named = rulesets.find((ruleset) => ruleset.slug === slug);
  return { ruleset: named ?? rulesets[0] ?? null, isMissing: slug !== '' && !named };
}

/** What the live settings of a published ruleset come to, in a few words. */
export function summarizeSettings(ruleset: RulesetSummaryItem, t: (key: string, params?: Record<string, string>) => string): string[] {
  const { visibility, moderationStatus } = ruleset;
  const hidden = [
    ...(visibility.showGeneralRules ? [] : [t('workspace.visibility.general')]),
    ...(visibility.showGroups ? [] : [t('workspace.visibility.groups')]),
    ...(visibility.showKillerOverrides ? [] : [t('workspace.visibility.killerOverrides')]),
  ];
  return [
    // Moderation wins over the organizer's own choice.
    moderationStatus === 'hidden'
      ? t('organizer.moderation.rulesetHidden')
      : moderationStatus === 'unlisted'
        ? t('organizer.moderation.rulesetUnlisted')
        : t(ruleset.isListed ? 'workspace.visibility.listed' : 'workspace.visibility.unlisted'),
    ...(ruleset.effectiveStatus === 'archived' ? [t('explorer.status.archived')] : []),
    t('workspace.visibility.export', { policy: t(`publication.export.${exportPolicyOf(visibility)}`) }),
    hidden.length > 0
      ? t('workspace.visibility.hidden', { layers: hidden.join(t('common.listSeparator')) })
      : t('workspace.visibility.allShown'),
  ];
}

/**
 * Only the flags that changed. Withdrawing something then works without the publishing requirements, and
 * saving never brings back what somebody else withdrew meanwhile.
 */
export function changedVisibility(before: VisibilityPolicy, after: VisibilityPolicy): Partial<VisibilityPolicy> {
  const from = completeVisibility(before);
  const to = completeVisibility(after);
  return Object.fromEntries(
    (Object.keys(to) as (keyof VisibilityPolicy)[]).filter((flag) => to[flag] !== from[flag]).map((flag) => [flag, to[flag]]),
  );
}

/** Changes to the live settings of a published ruleset or event. */
export interface SettingsPatch {
  visibility?: Partial<VisibilityPolicy>;
  isListed?: boolean;
  lifecycleMode?: RulesetLifecycleMode;
  /** `null` while the field for it is empty. */
  endsAt?: number | null;
  archived?: boolean;
}

/** The live settings. An event is never listed and always ends, so it has no choice of either. */
export interface Settings {
  visibility: VisibilityPolicy;
  isListed?: boolean;
  lifecycleMode?: RulesetLifecycleMode;
  endsAt?: number | null;
  archivedAt?: number | null;
}

/** The settings as a form shows them. */
export interface ShownSettings extends Omit<Settings, 'archivedAt'> {
  endsAt: number | null;
  archived: boolean;
}

export function applySettingsPatch(live: Settings, patch: SettingsPatch): ShownSettings {
  const lifecycleMode = patch.lifecycleMode ?? live.lifecycleMode;
  return {
    visibility: completeVisibility({ ...live.visibility, ...patch.visibility }),
    isListed: patch.isListed ?? live.isListed,
    lifecycleMode,
    endsAt: lifecycleMode === 'permanent' ? null : patch.endsAt !== undefined ? patch.endsAt : (live.endsAt ?? null),
    archived: patch.archived ?? Boolean(live.archivedAt),
  };
}

/** Only what differs from the live settings, so nothing when nothing does. */
export function settingsPatch(live: Settings, next: ShownSettings): SettingsPatch {
  const visibility = changedVisibility(live.visibility, next.visibility);
  const isOtherMode = next.lifecycleMode !== live.lifecycleMode;
  return {
    ...(Object.keys(visibility).length > 0 && { visibility }),
    ...(next.isListed !== live.isListed && { isListed: next.isListed }),
    ...(isOtherMode && { lifecycleMode: next.lifecycleMode }),
    ...(next.lifecycleMode !== 'permanent' && (isOtherMode || next.endsAt !== (live.endsAt ?? null)) && { endsAt: next.endsAt }),
    ...(next.archived !== Boolean(live.archivedAt) && { archived: next.archived }),
  };
}

/**
 * What is left of an edit on top of newer live settings. A part that is live already, or that they rule out, is
 * dropped for good, so that it cannot come back unseen with a later change of the live settings.
 */
export const rebaseSettingsPatch = (live: Settings, edit: SettingsPatch): SettingsPatch =>
  settingsPatch(live, applySettingsPatch(live, edit));

/** Whether a change makes nothing more public. The server allows it without the publishing requirements. */
export const onlyWithdraws = ({ visibility = {}, isListed, lifecycleMode, endsAt, archived }: SettingsPatch): boolean =>
  !isListed &&
  archived !== false &&
  lifecycleMode === undefined &&
  endsAt === undefined &&
  Object.values(visibility).every((value) => !value);

const isChange = (patch: SettingsPatch): boolean => Object.keys(patch).length > 0;

/** An edit on top of the live settings, which others may change while it goes on. */
export interface SettingsEdit<T extends Settings & { id: string }> {
  live: T;
  patch: SettingsPatch;
  /** What was live when the edit began. Where it differs by now, the person has to be told. */
  seen: T;
}

export const startSettingsEdit = <T extends Settings & { id: string }>(live: T): SettingsEdit<T> => ({ live, patch: {}, seen: live });

/** Goes on with newer live settings. The edit stays, unless they are those of something else. */
export const continueSettingsEdit = <T extends Settings & { id: string }>(edit: SettingsEdit<T>, live: T): SettingsEdit<T> =>
  edit.live.id === live.id && isChange(edit.patch)
    ? { live, patch: rebaseSettingsPatch(live, edit.patch), seen: edit.seen }
    : startSettingsEdit(live);

/** `YYYY-MM-DDTHH:mm` in the local time zone, for `datetime-local` fields. */
export function toLocalInput(timestamp: number | null | undefined): string {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  return new Date(timestamp - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** The field has no seconds, so the time that is saved comes back as it was. */
export function fromLocalInput(value: string, saved: number | null | undefined): number | null {
  if (saved && value === toLocalInput(saved)) return saved;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * What the form for a new event starts with. Groups and the source data are shared only by a choice made
 * there, and files that allow viewing only are not opened up unasked.
 */
export function newEventVisibility(
  manifest: Partial<VisibilityPolicy> | undefined,
  chosen: { showGroups: boolean; exportPolicy: ExportPolicy | null },
): Pick<VisibilityPolicy, 'showGroups' | 'allowTextExport' | 'allowDataDownload'> {
  const start = manifest && exportPolicyOf(manifest) === 'view' ? 'view' : 'text';
  return { showGroups: chosen.showGroups, ...exportFlags(chosen.exportPolicy ?? start) };
}

/**
 * Whether the rules page offers the text. The studio and the demo show someone's own files, which stay theirs to copy.
 * Any other ruleset offers nothing until it is loaded, because it may allow viewing only.
 */
export const offersTextExport = (sourceKey: string, ruleset: Pick<AnyRuleset, 'visibility'> | null): boolean =>
  sourceKey === 'sandbox' || sourceKey === 'demo' || (ruleset !== null && exportPolicyOf(ruleset.visibility) !== 'view');
