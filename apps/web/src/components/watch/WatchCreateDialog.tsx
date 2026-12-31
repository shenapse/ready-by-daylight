import React, { useId, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { useNavigate } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { createWatchlist } from '../../lib/api';
import { useApp } from '../../lib/context';
import { loadSelection } from '../../lib/crafterStorage';
import { loadRecentEvents, loadRecentRulesets } from '../../lib/recentRulesets';
import type { WatchNotifyMode, WatchTargetInput } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { manageableOrgs, targetOfPickerValue, targetOfSelection, unmetForWatch, WATCH_NAME_MAX } from '../../lib/watch';
import { Dialog } from '../Dialog';
import { eventRulesetValue, publicRulesetValue, RulesetPicker } from '../RulesetPicker';
import { Button, inputClass } from '../ui';
import { NotifyModeCards, WatchEligibilityNotice } from './WatchStatus';

const pickerValue = (target: WatchTargetInput | null): string =>
  !target ? '' : target.type === 'ruleset' ? publicRulesetValue(target.orgSlug, target.rulesetSlug) : eventRulesetValue(target.id);

/** Who owns a new watchlist. Shown only to people who can choose. */
export function WatchOwnerSelect({ value, onChange }: { value: string; onChange: (orgSlug: string) => void }): React.JSX.Element | null {
  const { t } = useI18n();
  const { auth } = useApp();
  const orgs = manageableOrgs(auth.memberships);
  if (orgs.length === 0) return null;
  return (
    <label className="block text-xs font-semibold text-slate-400">
      {t('watch.create.owner')}
      <select value={value} onChange={(e) => onChange(e.target.value)} className={`mt-1 ${inputClass}`}>
        <option value="">{t('watch.personal')}</option>
        {orgs.map((org) => (
          <option key={org.orgSlug} value={org.orgSlug}>
            {org.orgName}
          </option>
        ))}
      </select>
    </label>
  );
}

export function WatchCreateDialog({ orgSlug = '', onClose: onClosed }: { orgSlug?: string; onClose: () => void }): React.JSX.Element {
  const { t } = useI18n();
  const { auth, gameLocale, publicRulesets } = useApp();
  const navigate = useNavigate();
  const { busy, run } = useAction();
  const [recentRulesets] = useState(loadRecentRulesets);
  const [recentEvents] = useState(() => loadRecentEvents());
  /** Null until the person types one: the target's name stands in. */
  const [newName, setNewName] = useState<string | null>(null);
  const formId = useId();
  const [owner, setOwner] = useState(orgSlug);
  const [target, setTarget] = useState(() => targetOfSelection(loadSelection()));
  const [notifyMode, setNotifyMode] = useState<WatchNotifyMode>('regression');
  const unmet = unmetForWatch(auth, 'manage', owner || null);
  // The new watchlist opens by itself, which nobody expects after closing the dialog.
  const onClose = () => {
    if (busy === null) onClosed();
  };

  const label = (() => {
    if (!target) return t('watch.create.chooseTarget');
    if (target.type === 'ephemeral_ruleset') {
      const event = recentEvents.find(({ eventId }) => eventId === target.id);
      return `${t('events.temporaryPrefix')} ${(event && resolveLocalizedText(event.name, gameLocale)) || target.id}`;
    }
    const listed = publicRulesets.find((rs) => rs.org.slug === target.orgSlug && rs.slug === target.rulesetSlug);
    const recent = recentRulesets.find((rs) => rs.orgSlug === target.orgSlug && rs.rulesetSlug === target.rulesetSlug);
    const text = listed?.name ?? recent?.rulesetName;
    return `${listed?.org.name ?? recent?.orgName ?? target.orgSlug} — ${(text && resolveLocalizedText(text, gameLocale)) || target.rulesetSlug}`;
  })();

  const targetText = (() => {
    if (!target) return '';
    if (target.type === 'ephemeral_ruleset') {
      const event = recentEvents.find(({ eventId }) => eventId === target.id);
      return event ? resolveLocalizedText(event.name, gameLocale) : '';
    }
    const text =
      publicRulesets.find((rs) => rs.org.slug === target.orgSlug && rs.slug === target.rulesetSlug)?.name ??
      recentRulesets.find((rs) => rs.orgSlug === target.orgSlug && rs.rulesetSlug === target.rulesetSlug)?.rulesetName;
    return (text && resolveLocalizedText(text, gameLocale)) || target.rulesetSlug;
  })();
  const name = (newName ?? targetText).slice(0, WATCH_NAME_MAX);
  const isReady = name.trim() !== '' && target !== null && unmet === null;

  const create = () =>
    void run('create', async () => {
      const created = await createWatchlist({
        name: name.trim(),
        ...(owner && { orgSlug: owner }),
        target: target!,
        notifyMode,
      });
      await navigate({ to: '/watch/$listId', params: { listId: created.watchlist.id }, search: {} });
    });

  return (
    <Dialog
      title={t('watch.create.action')}
      onClose={onClose}
      keepOpen
      initialFocus="input"
      footer={
        <>
          <Button disabled={busy !== null} onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form={formId} tone="primary" busy={busy !== null} disabled={!isReady}>
            {t('watch.create.confirm')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (isReady && busy === null) create();
        }}
      >
        <label className="block text-xs font-semibold text-slate-400">
          {t('watch.create.name')}
          <input required maxLength={WATCH_NAME_MAX} value={name} onChange={(e) => setNewName(e.target.value)} className={`mt-1 ${inputClass}`} />
        </label>
      </form>
      <WatchOwnerSelect value={owner} onChange={setOwner} />
      {unmet && <WatchEligibilityNotice eligibility={unmet} />}
      <div className="space-y-1">
        <span className="text-xs font-semibold text-slate-400">{t('watch.create.target')}</span>
        {/* The list opens under the nearest positioned element. */}
        <div className="relative flex">
          <RulesetPicker
            value={pickerValue(target)}
            label={label}
            recentRulesets={recentRulesets}
            recentEvents={recentEvents}
            onChange={(value) => setTarget(targetOfPickerValue(value))}
          />
        </div>
        <p className="text-xs text-slate-400">{t('watch.create.targetNote')}</p>
      </div>
      <NotifyModeCards value={notifyMode} onChange={setNotifyMode} />
    </Dialog>
  );
}
