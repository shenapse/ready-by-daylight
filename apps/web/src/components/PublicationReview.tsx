import React, { useRef, useState } from 'react';
import { getCatalog, resolveEntityName } from '@rbd/catalog';
import {
  groupChangeLabel,
  type PublicationReview,
  type ReviewCause,
  type ReviewComboRelaxation,
  type ReviewEntry,
  type ReviewLimitRelaxation,
} from '@rbd/core';
import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { sortByKiller, sortKillerSlugs } from '../lib/entityOrder';
import { useDialog } from '../lib/useDialog';

const COLLAPSED_ENTRIES = 12;

function entityLabel(category: ReviewEntry['category'], slug: string, locale: string): string {
  const catalog = getCatalog();
  const entity =
    category === 'killers'
      ? catalog.killers[slug]
      : category === 'maps'
        ? catalog.maps[slug]
        : category.endsWith('perks')
          ? catalog.perks[slug]
          : category === 'survivor_items'
            ? catalog.items[slug]
            : category === 'survivor_item_addons'
              ? catalog.itemAddons[slug]
              : category === 'killer_power_addons'
                ? catalog.powerAddons[slug]
                : catalog.offerings[slug];
  return entity ? resolveEntityName(entity, locale) : slug;
}

const killerLabel = (slug: string, locale: string): string => {
  const killer = getCatalog().killers[slug];
  return killer ? resolveEntityName(killer, locale) : slug;
};

function useCauseText(locale: string) {
  const { t } = useI18n();
  return (cause: ReviewCause): string => {
    switch (cause.kind) {
      case 'exception': {
        const target = cause.killer
          ? killerLabel(cause.killer, locale)
          : cause.group
            ? t('review.target.group', { group: cause.group })
            : t('review.target.everyone');
        return t('review.cause.exception', { target, where: cause.where });
      }
      case 'was_banned':
      case 'banned':
      case 'limit_set':
      case 'was_limited':
        return t(`review.cause.${cause.kind}`, { where: cause.where });
      case 'rarity_listed':
        return t('review.cause.rarity_listed', { where: cause.where, rarity: t(`studio.rarity.${cause.rarity}`) });
      default:
        return t(`review.cause.${cause.kind}`);
    }
  };
}

function EntryList({
  entries,
  locale,
  tone,
}: {
  entries: ReviewEntry[];
  locale: string;
  tone: 'allowed' | 'prohibited';
}): React.JSX.Element {
  const { t } = useI18n();
  const causeText = useCauseText(locale);
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? entries : entries.slice(0, COLLAPSED_ENTRIES);
  const separator = t('common.listSeparator');
  return (
    <>
      <ul className="space-y-1.5">
        {shown.map((entry) => (
          <li
            key={`${entry.category}|${entry.slug}|${entry.from}|${entry.to}`}
            className={`rounded-lg border px-3 py-2 text-xs ${
              tone === 'allowed'
                ? 'border-amber-500/35 bg-amber-950/20 text-amber-100'
                : 'border-slate-700 bg-slate-900/50 text-slate-200'
            }`}
          >
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-semibold">{entityLabel(entry.category, entry.slug, locale)}</span>
              <span className="text-xs text-slate-400">
                {entry.category === 'killers' ? t('review.category.killers') : entry.category === 'maps' ? t('review.category.maps') : t(`explorer.category.${entry.category}`)}
              </span>
              <span className="font-mono text-xs text-slate-400">
                {t(`review.status.${entry.from}`)} → {t(`review.status.${entry.to}`)}
              </span>
            </div>
            {(entry.killers.length > 0 || entry.baseline) && (
              <div className="mt-0.5 text-xs text-slate-300">
                {entry.killers.length > 0 &&
                  t('review.against', {
                    killers: sortKillerSlugs(entry.killers, locale).map((slug) => killerLabel(slug, locale)).join(separator),
                  })}
                {entry.killers.length > 0 && entry.baseline && separator}
                {entry.baseline && t('review.withoutOpponent')}
              </div>
            )}
            {(entry.details ?? []).length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs text-slate-400">
                {entry.details.map((cause, index) => (
                  <li key={index} className="font-mono">
                    {causeText(cause)}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {entries.length > COLLAPSED_ENTRIES && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="text-xs font-semibold text-sky-300 hover:text-sky-200"
        >
          {expanded ? t('review.showLess') : t('review.showAll', { count: entries.length })}
        </button>
      )}
    </>
  );
}

const perkLabel = (slug: string, locale: string): string => {
  const perk = getCatalog().perks[slug];
  return perk ? resolveEntityName(perk, locale) : slug;
};

/** Lifted combination bans: the restriction is relaxed, which does not make every build with these perks legal. */
function ComboList({
  combos,
  locale,
  tone = 'relaxed',
}: {
  combos: ReviewComboRelaxation[];
  locale: string;
  tone?: 'relaxed' | 'banned';
}): React.JSX.Element {
  const { t } = useI18n();
  const causeText = useCauseText(locale);
  const separator = t('common.listSeparator');
  return (
    <ul className="space-y-1.5">
      {combos.map((combo) => (
        <li
          key={`${combo.kind}|${combo.perks.join('+')}`}
          className={`rounded-lg border px-3 py-2 text-xs ${
            tone === 'relaxed'
              ? 'border-amber-500/35 bg-amber-950/20 text-amber-100'
              : 'border-slate-700 bg-slate-900/50 text-slate-200'
          }`}
        >
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-semibold">{combo.perks.map((perk) => perkLabel(perk, locale)).join(' + ')}</span>
            <span className="text-xs text-slate-400">{t(`review.comboKind.${combo.kind}`)}</span>
            <span className="font-mono text-xs text-slate-400">
              {tone === 'relaxed' ? t('review.comboLifted') : t('review.comboBanned')}
            </span>
          </div>
          {(combo.killers.length > 0 || combo.baseline) && (
            <div className="mt-0.5 text-xs text-slate-300">
              {combo.killers.length > 0 &&
                t('review.against', { killers: sortKillerSlugs(combo.killers, locale).map((slug) => killerLabel(slug, locale)).join(separator) })}
              {combo.killers.length > 0 && combo.baseline && separator}
              {combo.baseline && t('review.withoutOpponent')}
            </div>
          )}
          {combo.details.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-slate-400">
              {combo.details.map((cause, index) => (
                <li key={index} className="font-mono">
                  {causeText(cause)}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Loosened team limits: builds may use more copies or items than before. */
function LimitList({ limits, locale }: { limits: ReviewLimitRelaxation[]; locale: string }): React.JSX.Element {
  const { t } = useI18n();
  const causeText = useCauseText(locale);
  const separator = t('common.listSeparator');
  const label = ({ limit, key }: ReviewLimitRelaxation): string => {
    if (key === undefined) return t(`review.limit.${limit}`);
    const name =
      limit === 'perk_repetition' ? perkLabel(key, locale) : t(`explorer.itemType.${key}`);
    return t(`review.limit.${limit}`, { name });
  };
  const value = (limit: number | null) => (limit === null ? t('review.limit.none') : String(limit));
  return (
    <ul className="space-y-1.5">
      {limits.map((limit) => (
        <li
          key={`${limit.limit}|${limit.key ?? ''}|${limit.from}|${limit.to}`}
          className="rounded-lg border border-amber-500/35 bg-amber-950/20 px-3 py-2 text-xs text-amber-100"
        >
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-semibold">{label(limit)}</span>
            <span className="font-mono text-xs text-slate-400">
              {value(limit.from)} → {value(limit.to)}
            </span>
          </div>
          {(limit.killers.length > 0 || limit.baseline) && (
            <div className="mt-0.5 text-xs text-slate-300">
              {limit.killers.length > 0 &&
                t('review.against', { killers: sortKillerSlugs(limit.killers, locale).map((slug) => killerLabel(slug, locale)).join(separator) })}
              {limit.killers.length > 0 && limit.baseline && separator}
              {limit.baseline && t('review.withoutOpponent')}
            </div>
          )}
          {limit.details.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-slate-400">
              {limit.details.map((cause, index) => (
                <li key={index} className="font-mono">
                  {causeText(cause)}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

type ReviewRequirementItem = NonNullable<PublicationReview['relaxedRequirements']>[number];

function RequirementList({
  requirements,
  locale,
  tone = 'relaxed',
}: {
  requirements: ReviewRequirementItem[];
  locale: string;
  tone?: 'relaxed' | 'required';
}): React.JSX.Element {
  const { t } = useI18n();
  const causeText = useCauseText(locale);
  const separator = t('common.listSeparator');
  const countText = (count: number | null, category: string) =>
    count === null
      ? t('review.requirementNone')
      : t(category.startsWith('survivor_') ? 'review.requirementSurvivors' : 'review.requirementSlots', { count });
  return (
    <ul className="space-y-1.5">
      {requirements.map((req) => (
        <li
          key={`${req.category}|${req.slugs.join('/')}|${req.from}|${req.to}`}
          className={`rounded-lg border px-3 py-2 text-xs ${
            tone === 'relaxed'
              ? 'border-amber-500/35 bg-amber-950/20 text-amber-100'
              : 'border-slate-700 bg-slate-900/50 text-slate-200'
          }`}
        >
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-semibold">
              {req.slugs.length > 1 && <span className="mr-1 font-normal text-slate-400">{t('review.anyOf')}</span>}
              {req.slugs.map((slug) => entityLabel(req.category, slug, locale)).join(' / ')}
            </span>
            <span className="text-xs text-slate-400">{t(`explorer.category.${req.category}`)}</span>
            <span className="font-mono text-xs text-slate-400">
              {countText(req.from, req.category)} → {countText(req.to, req.category)}
            </span>
          </div>
          {(req.killers.length > 0 || req.baseline) && (
            <div className="mt-0.5 text-xs text-slate-300">
              {req.killers.length > 0 &&
                t('review.against', {
                  killers: sortKillerSlugs(req.killers, locale)
                    .map((slug) => killerLabel(slug, locale))
                    .join(separator),
                })}
              {req.killers.length > 0 && req.baseline && separator}
              {req.baseline && t('review.withoutOpponent')}
            </div>
          )}
          {req.details.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-slate-400">
              {req.details.map((cause, index) => (
                <li key={index} className="font-mono">
                  {causeText(cause)}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

export interface PublicationReviewPanelProps {
  review: PublicationReview;
  locale: string;
  /** Whether the newly allowed list is acknowledged. Without `onAcknowledgedChange`, no checkbox is shown. */
  acknowledged?: boolean;
  onAcknowledgedChange?: (acknowledged: boolean) => void;
  /** Replaces the heading and the line saying what is compared, outside a publication. */
  title?: string;
  description?: string;
}

/**
 * What publishing changes compared with the live version (hotfix included), newly allowed content
 * first. One checkbox acknowledges the whole newly allowed list and every relaxed restriction.
 */
export function PublicationReviewPanel({
  review,
  locale,
  acknowledged = false,
  onAcknowledgedChange,
  title,
  description,
}: PublicationReviewPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const exception = (e: PublicationReview['exceptions']['added'][number]) =>
    `${e.file} ${e.restriction}${e.killer ? ` → ${killerLabel(e.killer, locale)}` : ''}${e.group ? ` → ${t('review.target.group', { group: e.group })}` : ''}`;
  const lists: [string, string[]][] = [
    [t('review.exceptionsAdded', { count: review.exceptions.added.length }), review.exceptions.added.map(exception)],
    [t('review.exceptionsRemoved', { count: review.exceptions.removed.length }), review.exceptions.removed.map(exception)],
    [
      t('review.poolAdded', { count: review.poolInclusions.added.length }),
      review.poolInclusions.added.map(({ category, slug }) => `${category}: ${slug}`),
    ],
    [
      t('review.poolRemoved', { count: review.poolInclusions.removed.length }),
      review.poolInclusions.removed.map(({ category, slug }) => `${category}: ${slug}`),
    ],
    [
      t('review.groupChanges'),
      sortByKiller(review.groupChanges, locale).map((move) =>
        t('review.groupChange', {
          killer: killerLabel(move.killerSlug, locale),
          groups: groupChangeLabel(move),
          allowed: move.newlyAllowed,
          prohibited: move.newlyProhibited,
          relaxed: move.relaxedRestrictions ?? 0,
        }),
      ),
    ],
    [t('review.hotfixWithdrawn'), review.withdrawnHotfixBans],
    [t('review.warnings'), review.warnings.map((d) => `${d.file}${d.line ? `:${d.line}` : ''} ${d.message}`)],
  ];
  const { required } = review.acknowledgement;

  return (
    <section aria-label={title ?? t('review.title')} className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-100">
          <ShieldAlert className="h-4 w-4 text-amber-400" />
          {title ?? t('review.title')}
        </h3>
        <p className="text-xs text-slate-400">
          {description ??
            (review.firstPublication
            ? t('review.first')
            : review.previous?.hotfixActive
              ? t('review.comparedWithHotfix', { version: review.previous?.version ?? '—' })
              : t('review.comparedWith', { version: review.previous?.version ?? '—' }))}
        </p>
        {review.catalog && (
          <p className="text-xs text-sky-300">
            {t('review.catalogChange', { before: review.catalog.before ?? '—', after: review.catalog.after ?? '—' })}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">
          {t('review.newlyAllowed', { count: review.newlyAllowed.length })}
        </h4>
        {review.newlyAllowed.length > 0 ? (
          <EntryList entries={review.newlyAllowed} locale={locale} tone="allowed" />
        ) : (
          <p className="text-xs text-slate-400">{t('review.newlyAllowedNone')}</p>
        )}
      </div>

      {(review.relaxedCombos ?? []).length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">
            {t('review.relaxedCombos', { count: review.relaxedCombos.length })}
          </h4>
          <p className="text-xs text-slate-400">{t('review.relaxedCombosNote')}</p>
          <ComboList combos={review.relaxedCombos} locale={locale} />
        </div>
      )}

      {(review.relaxedLimits ?? []).length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">
            {t('review.relaxedLimits', { count: review.relaxedLimits.length })}
          </h4>
          <p className="text-xs text-slate-400">{t('review.relaxedLimitsNote')}</p>
          <LimitList limits={review.relaxedLimits} locale={locale} />
        </div>
      )}

      {(review.relaxedRequirements ?? []).length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">
            {t('review.relaxedRequirements', { count: review.relaxedRequirements!.length })}
          </h4>
          <RequirementList requirements={review.relaxedRequirements!} locale={locale} tone="relaxed" />
        </div>
      )}

      {(review.newlyRequired ?? []).length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-slate-300">
            {t('review.newlyRequired', { count: review.newlyRequired!.length })}
          </summary>
          <div className="mt-2">
            <RequirementList requirements={review.newlyRequired!} locale={locale} tone="required" />
          </div>
        </details>
      )}

      {(review.newlyBannedCombos ?? []).length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-slate-300">
            {t('review.newlyBannedCombos', { count: review.newlyBannedCombos.length })}
          </summary>
          <div className="mt-2">
            <ComboList combos={review.newlyBannedCombos} locale={locale} tone="banned" />
          </div>
        </details>
      )}

      {review.newlyProhibited.length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-slate-300">
            {t('review.newlyProhibited', { count: review.newlyProhibited.length })}
          </summary>
          <div className="mt-2">
            <EntryList entries={review.newlyProhibited} locale={locale} tone="prohibited" />
          </div>
        </details>
      )}

      {lists
        .filter(([, items]) => items.length > 0)
        .map(([title, items]) => (
          <div key={title} className="space-y-1">
            <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
              {title === t('review.warnings') && <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />}
              {title}
            </h4>
            <ul className="space-y-0.5 font-mono text-xs text-slate-400">
              {items.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>
        ))}

      {onAcknowledgedChange &&
        (required ? (
          <label className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-950/30 p-3 text-xs font-semibold text-amber-100">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => onAcknowledgedChange(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-amber-500"
            />
            <span>
              {t('review.acknowledge', {
                count: review.newlyAllowed.length,
                relaxed:
                  (review.relaxedCombos ?? []).length +
                  (review.relaxedLimits ?? []).length +
                  (review.relaxedRequirements ?? []).length,
              })}
            </span>
          </label>
        ) : (
          <p className="flex items-center gap-1.5 text-xs text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {t('review.noAcknowledgement')}
          </p>
        ))}
    </section>
  );
}

/**
 * Tracks the acknowledgement of one review. It resets whenever the reviewed newly allowed list
 * changes, because the token identifies that list.
 */
export function useReviewAcknowledgement(review: PublicationReview | null | undefined) {
  const [acknowledgedToken, setAcknowledgedToken] = useState<string | null>(null);
  const token = review?.acknowledgement.token ?? null;
  const acknowledged = token !== null && acknowledgedToken === token;
  return {
    acknowledged,
    setAcknowledged: (value: boolean) => setAcknowledgedToken(value ? token : null),
    /** What to send as `acknowledgeNewlyAllowed`, if anything. */
    acknowledgement: review?.acknowledgement.required && acknowledged ? (token ?? undefined) : undefined,
    /** Whether publishing may proceed. */
    ready: !review || !review.acknowledgement.required || acknowledged,
  };
}

export interface PublicationReviewDialogProps {
  review: PublicationReview;
  locale: string;
  busy?: boolean;
  onConfirm: (acknowledgement: string | undefined) => void;
  onCancel: () => void;
}

/** Asks for the acknowledgement before a publication that the server or a local check flagged. */
export function PublicationReviewDialog({
  review,
  locale,
  busy = false,
  onConfirm,
  onCancel,
}: PublicationReviewDialogProps): React.JSX.Element {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const { acknowledged, setAcknowledged, acknowledgement, ready } = useReviewAcknowledgement(review);
  useDialog(panelRef, true, onCancel);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs" onClick={onCancel}>
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="publication-review-title"
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-800 bg-[#111623] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id="publication-review-title" className="text-base font-bold text-slate-100">
            {t('review.dialogTitle')}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label={t('common.close')}
            className="rounded-lg p-1 text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <PublicationReviewPanel
          review={review}
          locale={locale}
          acknowledged={acknowledged}
          onAcknowledgedChange={setAcknowledged}
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 hover:border-slate-500"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={!ready || busy}
            onClick={() => onConfirm(acknowledgement)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-4 py-2 text-xs font-bold text-white hover:bg-sky-600 disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('review.publish')}
          </button>
        </div>
      </div>
    </div>
  );
}
