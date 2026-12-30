import { type AnyRuleset, completeVisibility, exportFlags, type ExportPolicy, exportPolicyOf, type VisibilityPolicy } from '@rbd/core';
import type { RulesetSummaryItem } from './types';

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

/** Changes to the live settings of a published ruleset. Lifecycle and archiving are not among them. */
export interface SettingsPatch {
  visibility?: Partial<VisibilityPolicy>;
  isListed?: boolean;
}

type Settings = Pick<RulesetSummaryItem, 'visibility' | 'isListed'>;

export const applySettingsPatch = (live: Settings, patch: SettingsPatch): Settings => ({
  visibility: completeVisibility({ ...live.visibility, ...patch.visibility }),
  isListed: patch.isListed ?? live.isListed,
});

/** Only what differs from the live settings, so nothing when nothing does. */
export function settingsPatch(live: Settings, next: Settings): SettingsPatch {
  const visibility = changedVisibility(live.visibility, next.visibility);
  return {
    ...(Object.keys(visibility).length > 0 && { visibility }),
    ...(next.isListed !== live.isListed && { isListed: next.isListed }),
  };
}

/**
 * What is left of an edit on top of newer live settings. A part that is live already, or that they rule out, is
 * dropped for good, so that it cannot come back unseen with a later change of the live settings.
 */
export const rebaseSettingsPatch = (live: Settings, edit: SettingsPatch): SettingsPatch =>
  settingsPatch(live, applySettingsPatch(live, edit));

/** Whether a change makes nothing more public. The server allows it without the publishing requirements. */
export const onlyWithdraws = ({ visibility = {}, isListed }: SettingsPatch): boolean =>
  !isListed && Object.values(visibility).every((value) => !value);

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
