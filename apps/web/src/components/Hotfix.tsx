import React, { useMemo, useRef, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText, searchCatalog, type EntityCategory } from '@rbd/catalog';
import type { HotfixOverlay, PublicationReview } from '@rbd/core';
import { Flame, Trash2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { hotfixEphemeralEvent, reviewToAcknowledge } from '../lib/api';
import { useApp } from '../lib/context';
import type { EphemeralEventItem, HotfixResolution } from '../lib/types';
import { useAction } from '../lib/useAction';
import { useDialog } from '../lib/useDialog';
import { useConfirmedClose } from '../lib/useUnsavedInput';
import { PublicationReviewDialog } from './PublicationReview';
import { SearchInput } from './SearchInput';
import { Button, inputClass } from './ui';

export const HOTFIX_FIELDS = {
  disabledKillers: { category: 'killer', role: 'killer' },
  bannedKillerPerks: { category: 'perk', role: 'killer' },
  bannedSurvivorPerks: { category: 'perk', role: 'survivor' },
  bannedItems: { category: 'item', role: 'survivor' },
  bannedAddons: { category: ['item_addon', 'power_addon'] },
  bannedOfferings: { category: 'offering' },
  bannedMaps: { category: 'map' },
} as const satisfies Record<string, { category: EntityCategory | readonly EntityCategory[]; role?: 'killer' | 'survivor' }>;

export type HotfixField = keyof typeof HOTFIX_FIELDS;
const FIELD_NAMES = Object.keys(HOTFIX_FIELDS) as HotfixField[];

/** Adds or removes one entry; a field without entries is left out of the overlay. */
export function toggleHotfixEntry(overlay: HotfixOverlay, field: HotfixField, slug: string): HotfixOverlay {
  const current = overlay[field] ?? [];
  const next = current.includes(slug) ? current.filter((s) => s !== slug) : [...current, slug];
  const { [field]: _removed, ...rest } = overlay;
  return next.length > 0 ? { ...rest, [field]: next } : rest;
}

/** Whether the overlay bans anything; a reason alone is not a hotfix. */
export const hotfixBansAnything = (overlay: HotfixOverlay): boolean =>
  FIELD_NAMES.some((field) => (overlay[field] ?? []).length > 0);

function entityLabel(slug: string, locale: string): string {
  const catalog = getCatalog();
  const entity =
    catalog.killers[slug] ??
    catalog.perks[slug] ??
    catalog.items[slug] ??
    catalog.itemAddons[slug] ??
    catalog.powerAddons[slug] ??
    catalog.offerings[slug] ??
    catalog.maps[slug];
  return entity ? resolveEntityName(entity, locale) : slug;
}

/** Chooses what an emergency hotfix bans. */
export function HotfixPicker({
  value,
  onChange,
}: {
  value: HotfixOverlay;
  onChange: (overlay: HotfixOverlay) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const [field, setField] = useState<HotfixField>('bannedKillerPerks');
  const [search, setSearch] = useState('');
  const candidates = useMemo(() => {
    const meta: { category: EntityCategory | readonly EntityCategory[]; role?: 'killer' | 'survivor' } = HOTFIX_FIELDS[field];
    return searchCatalog(search, {
      category: typeof meta.category === 'string' ? meta.category : [...meta.category],
      role: meta.role,
      locale: gameLocale,
      limit: Infinity,
    });
  }, [field, search, gameLocale]);

  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        <select
          value={field}
          aria-label={t('hotfix.field')}
          onChange={(e) => {
            setField(e.target.value as HotfixField);
            setSearch('');
          }}
          className={inputClass}
        >
          {FIELD_NAMES.map((name) => (
            <option key={name} value={name}>
              {t(`hotfix.field.${name}`)} ({(value[name] ?? []).length})
            </option>
          ))}
        </select>
        <SearchInput value={search} onChange={setSearch} className="md:col-span-2" />
      </div>

      <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto rounded-xl border border-slate-800 bg-[#0b0f19] p-3 sm:grid-cols-3 lg:grid-cols-4">
        {candidates.length === 0 && (
          <p role="status" className="col-span-full py-4 text-center text-xs text-slate-400">
            {t('common.noMatches', { query: search.trim() })}
          </p>
        )}
        {candidates.map((item) => {
          const picked = (value[field] ?? []).includes(item.slug);
          return (
            <button
              key={item.slug}
              type="button"
              aria-pressed={picked}
              title={item.displayName}
              onClick={() => onChange(toggleHotfixEntry(value, field, item.slug))}
              className={`truncate rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                picked
                  ? 'border-rose-500 bg-rose-600 font-semibold text-white'
                  : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
              }`}
            >
              {item.displayName}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {FIELD_NAMES.flatMap((name) =>
          (value[name] ?? []).map((slug) => (
            <span
              key={`${name}-${slug}`}
              className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-950/50 px-2.5 py-1 text-xs text-rose-200"
            >
              {entityLabel(slug, gameLocale)}
              <button
                type="button"
                aria-label={t('hotfix.remove', { name: entityLabel(slug, gameLocale) })}
                onClick={() => onChange(toggleHotfixEntry(value, name, slug))}
                className="hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )),
        )}
      </div>
    </div>
  );
}

/** What a live hotfix bans, in words. */
export function HotfixSummary({ hotfix }: { hotfix: HotfixOverlay }): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  return (
    <ul className="space-y-0.5 text-xs">
      {hotfix.reason && <li className="font-semibold">{hotfix.reason}</li>}
      {FIELD_NAMES.filter((field) => (hotfix[field] ?? []).length > 0).map((field) => (
        <li key={field}>
          {t(`hotfix.field.${field}`)}:{' '}
          {hotfix[field]!.map((slug) => entityLabel(slug, gameLocale)).join(t('common.listSeparator'))}
        </li>
      ))}
      {hotfix.globalNotesOverride && <li>{resolveLocalizedText(hotfix.globalNotesOverride, gameLocale)}</li>}
    </ul>
  );
}

/** Before a publication replaces a version with a live hotfix: the person says what becomes of it. */
export function HotfixResolutionChoice({
  hotfix,
  value,
  onChange,
  disabled = false,
}: {
  hotfix: HotfixOverlay;
  value: HotfixResolution | null;
  onChange: (resolution: HotfixResolution) => void;
  disabled?: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <fieldset
      disabled={disabled}
      className="space-y-2 rounded-xl border border-amber-500/45 bg-amber-950/25 p-3 text-xs text-amber-100"
    >
      <legend className="flex items-center gap-1.5 px-1 font-bold">
        <Flame className="h-3.5 w-3.5" />
        {t('hotfix.resolve.title')}
      </legend>
      <HotfixSummary hotfix={hotfix} />
      {(['keep', 'discard'] as const).map((resolution) => (
        <label key={resolution} className="flex items-start gap-2">
          <input
            type="radio"
            checked={value === resolution}
            onChange={() => onChange(resolution)}
            className="mt-0.5"
          />
          <span>{t(`hotfix.resolve.${resolution}`)}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** Adds bans to a published event, or withdraws its hotfix. The project's files never change. */
export function EventHotfixDialog({
  event,
  onDone,
  onClose: onClosed,
}: {
  event: EphemeralEventItem;
  onDone: () => Promise<void> | void;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const { busy, run } = useAction();
  const panelRef = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState<HotfixOverlay>({});
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState<{ review: PublicationReview; hotfix: HotfixOverlay | null } | null>(null);
  const onClose = useConfirmedClose(hotfixBansAnything(overlay) || reason.trim() !== '', onClosed);
  // The review dialog on top handles its own keys.
  useDialog(panelRef, pending === null, onClose);

  const apply = (hotfix: HotfixOverlay | null, acknowledgeNewlyAllowed?: string) =>
    run(
      hotfix ? 'apply' : 'withdraw',
      async () => {
        await hotfixEphemeralEvent(event.id, {
          hotfix,
          expectedRevision: event.revision,
          ...(acknowledgeNewlyAllowed && { acknowledgeNewlyAllowed }),
        });
        onClosed();
        await onDone();
      },
      {
        success: t(hotfix ? 'hotfix.applied' : 'hotfix.withdrawn'),
        onError: (error) => {
          const review = reviewToAcknowledge(error);
          setPending(review && { review, hotfix });
          return review !== null;
        },
      },
    );

  if (pending) {
    return (
      <PublicationReviewDialog
        review={pending.review}
        locale={gameLocale}
        busy={busy !== null}
        onConfirm={(token) => void apply(pending.hotfix, token)}
        onCancel={() => setPending(null)}
      />
    );
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" onClick={onClose}>
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-hotfix-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-2xl space-y-3 overflow-y-auto rounded-2xl border border-slate-800 bg-[#111623] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="event-hotfix-title" className="flex items-center gap-2 text-base font-bold text-slate-100">
            <Flame className="h-5 w-5 text-amber-400" />
            {t('hotfix.event.title')}
          </h2>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="rounded-lg p-1 text-slate-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="text-xs leading-relaxed text-slate-400">{t('hotfix.event.description')}</p>
        {event.hotfix && (
          <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-xs text-amber-100">
            <p className="font-bold">{t('hotfix.event.current')}</p>
            <HotfixSummary hotfix={event.hotfix} />
            <Button tone="danger" icon={Trash2} busy={busy === 'withdraw'} disabled={busy !== null} onClick={() => void apply(null)}>
              {t('hotfix.event.withdraw')}
            </Button>
          </div>
        )}
        <HotfixPicker value={overlay} onChange={setOverlay} />
        <label className="block text-xs font-semibold text-slate-400">
          {t('hotfix.reason')}
          <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className={`mt-1 ${inputClass}`} />
        </label>
        <Button
          tone="primary"
          icon={Flame}
          busy={busy === 'apply'}
          disabled={busy !== null || !hotfixBansAnything(overlay)}
          onClick={() => void apply({ ...overlay, ...(reason.trim() && { reason: reason.trim() }) })}
        >
          {t('hotfix.event.apply')}
        </Button>
      </div>
    </div>
  );
}
