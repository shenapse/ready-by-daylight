import React, { useId, useState } from 'react';
import { type CompiledKiller, mutateKillerSettings, mutatePoolEntries } from '@rbd/core';
import { Ban, CircleCheck, CircleMinus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { isInPool, poolEntry, poolPatch, poolReasoned, poolState } from '../../../lib/ruleEditing';
import { Dialog } from '../../Dialog';
import { Button, StateText } from '../../ui';
import { usePreview } from '../context';
import { Unsaved } from './DraftChanges';
import { ReasonEditor } from './ReasonEditor';

const WAYS = ['ban', 'pool'] as const;
type Way = (typeof WAYS)[number];

/** Whether a killer can be played. The files know two ways to rule one out, so the person chooses between them. */
export function KillerAvailability({ killer }: { killer: CompiledKiller }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName } = usePreview();
  const [choosing, setChoosing] = useState(false);
  if (!editing) return null;
  const { killerSlug: slug, status } = killer;
  const name = killerName(slug);
  const pool = poolState(ruleset, 'killers', slug);
  const inPool = isInPool(pool);
  const reasoned = poolReasoned(ruleset, 'killers', slug);
  // `null` takes the setting out again, so that lifting a new ban leaves no trace in the file.
  const setBanned = (banned: boolean) =>
    editing.apply(t(banned ? 'studio.edit.did.killerBan' : 'studio.edit.did.killerUnban', { name }), (files) =>
      mutateKillerSettings(files, slug, { disabled: banned || null }, editing.catalog),
    );
  const setInPool = (joins: boolean) => {
    const action = joins ? poolEntry(pool) : 'disable';
    return editing.apply(t(`studio.edit.did.pool.${action}`, { name }), (files) => mutatePoolEntries(files, poolPatch('killers', slug, action), editing.catalog));
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="min-w-28 text-xs font-semibold text-slate-200">{t('studio.edit.availability')}</span>
        {!inPool ? (
          <>
            <StateText tone="bad" icon={CircleMinus}>
              {t(`studio.edit.availability.${pool === 'cutoff' ? 'cutoff' : 'out'}`)}
            </StateText>
            <Button onClick={() => setInPool(true)}>{t(`studio.edit.poolAction.${poolEntry(pool)}`)}</Button>
          </>
        ) : status === 'banned' ? (
          <>
            <StateText tone="bad" icon={Ban}>
              {t('studio.edit.availability.banned')}
            </StateText>
            <Button onClick={() => setBanned(false)}>{t('studio.edit.unban')}</Button>
            <ReasonEditor scope={{ kind: 'killer', killerSlug: slug }} entry={{ kind: 'killer' }} name={name} />
          </>
        ) : (
          <>
            <StateText tone="good" icon={CircleCheck}>
              {t(pool === 'included' ? 'studio.edit.availability.included' : 'studio.edit.availability.allowed')}
            </StateText>
            <Button tone="danger" icon={Ban} aria-haspopup="dialog" onClick={() => setChoosing(true)}>
              {t('studio.edit.availability.change')}…
            </Button>
          </>
        )}
        {reasoned && status !== 'banned' && <ReasonEditor scope={{ kind: 'pool' }} entry={reasoned} name={name} />}
      </div>
      <Unsaved
        match={({ scope, subject }) =>
          (scope.kind === 'killer' && scope.killerSlug === slug && subject.kind === 'status') ||
          (scope.kind === 'pool' && subject.kind === 'poolEntry' && subject.category === 'killers' && subject.slug === slug)
        }
      />
      {choosing && (
        <AvailabilityDialog
          name={name}
          onClose={() => setChoosing(false)}
          onChoose={(way) => {
            setChoosing(false);
            if (way === 'ban') setBanned(true);
            else setInPool(false);
          }}
        />
      )}
    </div>
  );
}

export function AvailabilityDialog({ name, onClose, onChoose }: { name: string; onClose: () => void; onChoose: (way: Way) => void }): React.JSX.Element {
  const { t } = useI18n();
  const group = useId();
  const [way, setWay] = useState<Way>('ban');
  return (
    <Dialog
      role="alertdialog"
      title={t('studio.edit.availability.title', { name })}
      onClose={onClose}
      initialFocus="[data-cancel]"
      footer={
        <>
          <Button data-cancel="" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button tone="danger" onClick={() => onChoose(way)}>
            {t(`studio.edit.availability.${way}.apply`)}
          </Button>
        </>
      }
    >
      <fieldset className="space-y-2">
        <legend className="sr-only">{t('studio.edit.availability.how')}</legend>
        {WAYS.map((option) => (
          <label
            key={option}
            className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 ${way === option ? 'border-sky-500 bg-sky-950/30' : 'border-slate-700 hover:border-slate-500'}`}
          >
            <input type="radio" name={group} className="mt-1" checked={way === option} onChange={() => setWay(option)} />
            <span className="space-y-0.5">
              <span className="block font-semibold text-slate-100">{t(`studio.edit.availability.${option}`)}</span>
              <span className="block text-xs text-slate-400">{t(`studio.edit.availability.${option}.note`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="text-xs">{t('studio.edit.availability.kept')}</p>
    </Dialog>
  );
}
