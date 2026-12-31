import React, { useRef, useState } from 'react';
import {
  groupChangeLabel,
  groupRulings,
  type PublicationReview,
  type ReviewCause,
  type ReviewComboRelaxation,
  type ReviewEntry,
  type ReviewLimitRelaxation,
} from '@rbd/core';
import { AlertTriangle, CheckCircle2, CircleDashed, Loader2, ShieldAlert, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { sortByKiller } from '../lib/entityOrder';
import { pooledRuleCategory } from '../lib/ruleCategories';
import { groupCauses } from '../lib/ruleSources';
import { useDialog } from '../lib/useDialog';
import { Diagnostics } from './Diagnostics';
import { EntityTag, EntityTags, entityTagName, KillerTags } from './EntityTag';
import { COLLAPSED_ENTRIES, FoldedList } from './Folded';
import { DisabledKillerList, HotfixRulingList } from './HotfixRulings';
import { MoreList } from './MoreList';
import { Rich } from './Rich';
import { RuleSources } from './RuleSources';
import { Badge } from './ui';

type Matchups = Pick<ReviewEntry, 'killers' | 'baseline' | 'details'>;

const STATUS_TONES = { allowed: 'good', banned: 'bad', out_of_pool: 'neutral', absent: 'neutral' } as const;

/** What changes, against whom, and by which rules: the same for every kind of change. */
function ReviewRow({
  attention,
  title,
  kind,
  change,
  matchups: { killers, baseline, details },
  locale,
}: {
  /** Something is permitted that was not. */
  attention: boolean;
  title: React.ReactNode;
  kind?: string;
  change: React.ReactNode;
  matchups: Matchups;
  locale: string;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className={`space-y-2 rounded-lg border px-3 py-2 text-xs text-slate-200 ${attention ? 'border-amber-500/35 bg-amber-950/15' : 'border-slate-700 bg-slate-900/50'}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {title}
        {kind && <span className="text-slate-400">{kind}</span>}
        <span className="inline-flex flex-wrap items-center gap-1.5">{change}</span>
      </div>
      {killers.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-slate-400">
          <Rich message="review.against" values={{ killers: <KillerTags slugs={killers} locale={locale} /> }} />
        </div>
      )}
      {baseline && (
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-500 px-2 py-0.5 font-semibold text-slate-200">
          <CircleDashed className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('review.withoutOpponent')}
        </span>
      )}
      {(details ?? []).length > 0 && <Causes causes={details} locale={locale} />}
    </div>
  );
}

function Causes({ causes, locale }: { causes: readonly ReviewCause[]; locale: string }): React.JSX.Element {
  const { t } = useI18n();
  const target = (cause: ReviewCause) =>
    cause.kind !== 'exception' ? null : cause.killer ? (
      <EntityTag category="killers" slug={cause.killer} locale={locale} />
    ) : (
      <span className="font-semibold text-slate-200">{cause.group ? t('review.target.group', { group: cause.group }) : t('review.target.everyone')}</span>
    );
  return (
    <ul className="space-y-1 text-slate-400">
      {groupCauses(causes).map(({ cause, sources }, index) => (
        <li key={index} className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <Rich
            message={`review.cause.${cause.kind}`}
            values={{
              where: <RuleSources sources={sources} locale={locale} />,
              target: target(cause),
              rarity: cause.kind === 'rarity_listed' && <span>{t(`studio.rarity.${cause.rarity}`)}</span>,
            }}
          />
        </li>
      ))}
    </ul>
  );
}

function EntryList({ entries, locale, tone }: { entries: ReviewEntry[]; locale: string; tone: 'allowed' | 'prohibited' }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <FoldedList items={entries} className="space-y-1.5">
      {(entry) => (
        <li key={`${entry.category}|${entry.slug}|${entry.from}|${entry.to}|${entry.origin ?? ''}`}>
          <ReviewRow
            attention={tone === 'allowed'}
            title={<EntityTag category={entry.category} slug={entry.slug} locale={locale} named />}
            kind={entry.category === 'killers' || entry.category === 'maps' ? t(`review.category.${entry.category}`) : t(`explorer.category.${entry.category}`)}
            change={
              <>
                <Badge tone={STATUS_TONES[entry.from]}>{t(`review.status.${entry.from}`)}</Badge>→<Badge tone={STATUS_TONES[entry.to]}>{t(`review.status.${entry.to}`)}</Badge>
              </>
            }
            matchups={entry}
            locale={locale}
          />
        </li>
      )}
    </FoldedList>
  );
}

/** Lifted combination bans: the restriction is relaxed, which does not make every build with these perks legal. */
function ComboList({ combos, locale, tone = 'relaxed' }: { combos: ReviewComboRelaxation[]; locale: string; tone?: 'relaxed' | 'banned' }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <FoldedList items={combos} className="space-y-1.5">
      {(combo) => (
        <li key={`${combo.kind}|${combo.perks.join('+')}`}>
          <ReviewRow
            attention={tone === 'relaxed'}
            title={<EntityTags category={combo.kind === 'killer' ? 'killer_perks' : 'survivor_perks'} slugs={combo.perks} joint="+" locale={locale} />}
            kind={t(`review.comboKind.${combo.kind}`)}
            change={<Badge tone={tone === 'relaxed' ? 'good' : 'bad'}>{tone === 'relaxed' ? t('review.comboLifted') : t('review.comboBanned')}</Badge>}
            matchups={combo}
            locale={locale}
          />
        </li>
      )}
    </FoldedList>
  );
}

/** Loosened team limits: builds may use more copies or items than before. */
function LimitList({ limits, locale }: { limits: ReviewLimitRelaxation[]; locale: string }): React.JSX.Element {
  const { t } = useI18n();
  const label = ({ limit, key }: ReviewLimitRelaxation): React.ReactNode => {
    if (key === undefined) return t(`review.limit.${limit}`);
    const name = limit === 'perk_repetition' ? <EntityTag category="survivor_perks" slug={key} locale={locale} named /> : <span>{t(`explorer.itemType.${key}`)}</span>;
    return <Rich message={`review.limit.${limit}`} values={{ name }} />;
  };
  const value = (limit: number | null) => (limit === null ? t('review.limit.none') : String(limit));
  return (
    <FoldedList items={limits} className="space-y-1.5">
      {(limit) => (
        <li key={`${limit.limit}|${limit.key ?? ''}|${limit.from}|${limit.to}`}>
          <ReviewRow
            attention
            title={<span className="inline-flex flex-wrap items-center gap-1.5 font-semibold">{label(limit)}</span>}
            change={
              <strong>
                {value(limit.from)} → {value(limit.to)}
              </strong>
            }
            matchups={limit}
            locale={locale}
          />
        </li>
      )}
    </FoldedList>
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
  const countText = (count: number | null, category: string) =>
    count === null
      ? t('review.requirementNone')
      : t(category.startsWith('survivor_') ? 'review.requirementSurvivors' : 'review.requirementSlots', { count });
  return (
    <FoldedList items={requirements} className="space-y-1.5">
      {(req) => (
        <li key={`${req.category}|${req.slugs.join('/')}|${req.from}|${req.to}`}>
          <ReviewRow
            attention={tone === 'relaxed'}
            title={
              <>
                {req.slugs.length > 1 && <span className="text-slate-400">{t('review.anyOf')}</span>}
                <EntityTags category={req.category} slugs={req.slugs} joint="/" locale={locale} />
              </>
            }
            kind={t(`explorer.category.${req.category}`)}
            change={
              <span>
                {countText(req.from, req.category)} → {countText(req.to, req.category)}
              </span>
            }
            matchups={req}
            locale={locale}
          />
        </li>
      )}
    </FoldedList>
  );
}

/** Pool changes by category, with each entity once. */
function PoolTags({ entries, locale }: { entries: PublicationReview['poolInclusions']['added']; locale: string }): React.JSX.Element {
  const { t } = useI18n();
  const categories = [...new Set(entries.map(({ category }) => category))];
  return (
    <ul className="space-y-1.5 text-xs">
      {categories.map((category) => (
        <li key={category} className="flex flex-wrap items-center gap-1.5">
          <span className="text-slate-400">{t(`manage.poolCategory.${category}`)}</span>
          <MoreList items={entries.filter((entry) => entry.category === category)} limit={COLLAPSED_ENTRIES} keyOf={({ slug }) => slug} label={t(`manage.poolCategory.${category}`)}>
            {({ slug }) => <EntityTag category={pooledRuleCategory(category, slug) ?? 'killers'} slug={slug} locale={locale} />}
          </MoreList>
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
    `${e.file} ${e.restriction}${e.killer ? ` → ${entityTagName('killers', e.killer, locale)}` : ''}${e.group ? ` → ${t('review.target.group', { group: e.group })}` : ''}`;
  const lists: [string, string[]][] = [
    [t('review.exceptionsAdded', { count: review.exceptions.added.length }), review.exceptions.added.map(exception)],
    [t('review.exceptionsRemoved', { count: review.exceptions.removed.length }), review.exceptions.removed.map(exception)],
    [
      t('review.groupChanges'),
      sortByKiller(review.groupChanges, locale).map((move) =>
        t('review.groupChange', {
          killer: entityTagName('killers', move.killerSlug, locale),
          groups: groupChangeLabel(move),
          allowed: move.newlyAllowed,
          prohibited: move.newlyProhibited,
          relaxed: move.relaxedRestrictions ?? 0,
        }),
      ),
    ],
    [t('review.hotfixWithdrawn'), review.withdrawnHotfixBans],
  ];
  const { required } = review.acknowledgement;
  const relaxedByFiles = review.relaxedByFiles ?? [];
  // One section unless a hotfix takes part: then what the files do and what a ruling does stand apart.
  const byRuling = review.newlyAllowed.filter(({ origin }) => origin === 'hotfix');
  const byFiles = review.newlyAllowed.filter(({ origin }) => origin !== 'hotfix');
  const allowed: { key: string; note?: string; entries: ReviewEntry[] }[] = [
    { key: byRuling.length > 0 ? 'review.newlyAllowed.files' : 'review.newlyAllowed', entries: byFiles },
    { key: 'review.newlyAllowed.hotfix', note: 'review.newlyAllowed.hotfixNote', entries: byRuling },
    { key: 'review.relaxedByFiles', note: 'review.relaxedByFilesNote', entries: relaxedByFiles },
  ];
  const isShown = ({ key, entries }: (typeof allowed)[number]) => entries.length > 0 || (key === 'review.newlyAllowed');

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

      {allowed.filter(isShown).map(({ key, note, entries }) => (
        <div key={key} className="space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">{t(key, { count: entries.length })}</h4>
          {note && <p className="text-xs text-slate-400">{t(note)}</p>}
          {entries.length > 0 ? (
            <EntryList entries={entries} locale={locale} tone="allowed" />
          ) : (
            <p className="text-xs text-slate-400">{t('review.newlyAllowedNone')}</p>
          )}
        </div>
      ))}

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

      {(['added', 'removed'] as const).map(
        (side) =>
          review.poolInclusions[side].length > 0 && (
            <div key={side} className="space-y-1.5">
              <h4 className="text-xs font-bold text-slate-300">
                {t(side === 'added' ? 'review.poolAdded' : 'review.poolRemoved', { count: review.poolInclusions[side].length })}
              </h4>
              <PoolTags entries={review.poolInclusions[side]} locale={locale} />
            </div>
          ),
      )}

      {lists
        .filter(([, items]) => items.length > 0)
        .map(([title, items]) => (
          <div key={title} className="space-y-1">
            <h4 className="text-xs font-bold text-slate-300">{title}</h4>
            <MoreList items={items.map((text, index) => ({ text, index }))} limit={COLLAPSED_ENTRIES} keyOf={({ index }) => String(index)} label={title} className="space-y-0.5 font-mono text-xs text-slate-400">
              {({ text }) => <span className="wrap-anywhere">{text}</span>}
            </MoreList>
          </div>
        ))}

      {review.warnings.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            {t('review.warnings')} ({review.warnings.length})
          </h4>
          <Diagnostics items={review.warnings} locale={locale} />
        </div>
      )}

      {(review.hotfixRulings ?? []).length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            {t('review.hotfixRulings', { count: groupRulings(review.hotfixRulings!).length })}
          </h4>
          <p className="text-xs text-slate-400">{t('review.hotfixRulingsNote')}</p>
          <HotfixRulingList rulings={review.hotfixRulings!} />
        </div>
      )}

      {(review.hotfixKillers ?? []).length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            {t('review.hotfixKillers', { count: review.hotfixKillers!.length })}
          </h4>
          <p className="text-xs text-slate-400">{t('review.hotfixRulingsNote')}</p>
          <DisabledKillerList killers={review.hotfixKillers!} />
        </div>
      )}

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
                count: review.newlyAllowed.length + relaxedByFiles.length,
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
