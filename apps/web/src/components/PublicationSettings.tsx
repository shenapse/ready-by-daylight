import React, { useId } from 'react';
import { EXPORT_POLICIES, exportFlags, exportPolicyOf, type VisibilityPolicy } from '@rbd/core';
import { useI18n } from '../i18n';
import type { RulesetSummaryItem } from '../lib/types';
import { Notice } from './ui';

export const LAYERS = [
  ['showGeneralRules', 'organizer.visibility.showGeneral'],
  ['showGroups', 'organizer.visibility.showGroups'],
  ['showKillerOverrides', 'organizer.visibility.showKillerOverrides'],
  ['showNotesInCrafter', 'organizer.visibility.showNotesInCrafter'],
] as const;

export type VisibilityLayer = (typeof LAYERS)[number][0];

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <fieldset className="min-w-0 space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3.5 text-xs text-slate-200">
      <legend className="px-1 font-semibold text-slate-100">{title}</legend>
      {description && <p className="leading-relaxed text-slate-400">{description}</p>}
      {children}
    </fieldset>
  );
}

/** What platform moderation did to a ruleset, which wins over its settings. */
export function RulesetModerationNotice({
  ruleset: { moderationStatus, moderationReason },
}: {
  ruleset: Pick<RulesetSummaryItem, 'moderationStatus' | 'moderationReason'>;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (!moderationStatus || moderationStatus === 'active') return null;
  const hidden = moderationStatus === 'hidden';
  return (
    <Notice tone={hidden ? 'error' : 'warning'} title={t(hidden ? 'organizer.moderation.rulesetHidden' : 'organizer.moderation.rulesetUnlisted')}>
      {moderationReason && <p>{moderationReason}</p>}
    </Notice>
  );
}

/**
 * Where a published ruleset or event is listed, what its players see, and what they may take with them.
 * The same for every place that publishes one.
 */
export function PublicationSettings<T extends Partial<VisibilityPolicy>>({
  value,
  onChange,
  listed,
  onListedChange,
}: {
  /** Only the layers it names are offered. */
  value: T;
  onChange: (value: T) => void;
  /** Left out for a temporary event, which is never listed. */
  listed?: boolean;
  onListedChange?: (listed: boolean) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const id = useId();
  const policy = exportPolicyOf(value);
  return (
    <div className="space-y-3">
      <Section title={t('publication.listing.heading')}>
        {listed === undefined ? (
          <p className="leading-relaxed text-slate-400">{t('publication.listing.event')}</p>
        ) : (
          <label className="flex cursor-pointer items-center gap-2.5">
            <input type="checkbox" checked={listed} onChange={(e) => onListedChange?.(e.target.checked)} className="h-4 w-4 shrink-0" />
            <span>{t('organizer.visibility.isListed')}</span>
          </label>
        )}
      </Section>

      <Section title={t('publication.visibility.heading')} description={t('publication.visibility.note')}>
        {LAYERS.filter(([layer]) => value[layer] !== undefined).map(([layer, label]) => (
          <label key={layer} className="flex cursor-pointer items-center gap-2.5">
            <input
              type="checkbox"
              checked={value[layer]}
              onChange={(e) => onChange({ ...value, [layer]: e.target.checked })}
              className="h-4 w-4 shrink-0"
            />
            <span>{t(label)}</span>
          </label>
        ))}
      </Section>

      <Section title={t('publication.export.heading')} description={t('publication.export.note')}>
        {EXPORT_POLICIES.map((option) => (
          <label key={option} className="flex cursor-pointer items-start gap-2.5">
            <input
              type="radio"
              name={`${id}-export`}
              value={option}
              checked={policy === option}
              onChange={() => onChange({ ...value, ...exportFlags(option) })}
              aria-describedby={`${id}-${option}`}
              className="mt-0.5 shrink-0"
            />
            <span className="min-w-0">
              <span className="font-semibold">{t(`publication.export.${option}`)}</span>
              <span id={`${id}-${option}`} className="block leading-relaxed text-slate-400">
                {t(`publication.export.${option}Note`)}
              </span>
            </span>
          </label>
        ))}
      </Section>
    </div>
  );
}
