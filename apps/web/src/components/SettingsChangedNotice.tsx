import React from 'react';
import { exportPolicyOf } from '@rbd/core';
import { useI18n } from '../i18n';
import { applySettingsPatch, type Settings, type ShownSettings } from '../lib/rulesetSettings';
import { LAYERS } from './PublicationSettings';
import { Button, Notice } from './ui';

/** Tells what somebody else saved since the edit of a form began, so that it is checked before saving again. */
export function SettingsChangedNotice({
  seen,
  live,
  shown,
  onDiscard,
}: {
  seen: Settings | null;
  live: Settings | null;
  /** What the form would save. It is named where it replaces what somebody else saved. */
  shown: ShownSettings | null;
  /** For a form that has no other way to take the live settings instead. */
  onDiscard?: () => void;
}): React.JSX.Element | null {
  const { t, locale } = useI18n();
  if (!seen || !live || !shown) return null;
  const versions = [applySettingsPatch(seen, {}), applySettingsPatch(live, {}), shown];
  const onOff = (value: boolean | undefined) => t(value ? 'publication.changed.on' : 'publication.changed.off');
  const mode = (value: string | undefined) => (value ? t(`organizer.lifecycle.${value}`) : '—');
  const date = (at: number | null) =>
    at === null ? '—' : new Date(at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const rows = [
    [t('organizer.visibility.isListed'), ...versions.map(({ isListed }) => onOff(isListed))],
    ...LAYERS.map(([layer, label]) => [t(label), ...versions.map(({ visibility }) => onOff(visibility[layer]))]),
    [t('publication.export.heading'), ...versions.map(({ visibility }) => t(`publication.export.${exportPolicyOf(visibility)}`))],
    [t('organizer.lifecycle.heading'), ...versions.map(({ lifecycleMode }) => mode(lifecycleMode))],
    [t('events.manager.endLabel'), ...versions.map(({ endsAt }) => date(endsAt))],
    [t('organizer.lifecycle.manualArchive'), ...versions.map(({ archived }) => onOff(archived))],
  ].filter(([, from, to]) => from !== to);
  if (rows.length === 0) return null;
  return (
    <Notice tone="warning" title={t('publication.changed.title')}>
      <ul className="list-disc space-y-0.5 pl-4">
        {rows.map(([label, from, to, mine]) => (
          <li key={label}>
            {t('publication.changed.row', { label: label!, from: from!, to: to! })}
            {mine !== to && <strong className="block">{t('publication.changed.replaces', { value: mine! })}</strong>}
          </li>
        ))}
      </ul>
      <p>{t('publication.changed.note')}</p>
      {onDiscard && <Button onClick={onDiscard}>{t('publication.changed.discard')}</Button>}
    </Notice>
  );
}
