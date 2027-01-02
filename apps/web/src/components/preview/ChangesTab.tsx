import React, { useMemo, useState } from 'react';
import { analyzeChangeImpact, type AuthoredChange, type ChangeImpact, type RuledCategory } from '@rbd/core';
import { useI18n } from '../../i18n';
import { isExplanationOnly, summarizeImpact } from '../../lib/changeImpact';
import { formatDateTime } from '../../lib/eligibility';
import { COMPARE_BASES, isSnapshotId, PREVIEW_BASES, type PreviewBase } from '../../lib/projectPreview';
import { PublicationReviewPanel } from '../PublicationReview';
import { RulesetDiffView } from '../RulesetDiffView';
import { Badge, Button, Loading, Notice, Panel } from '../ui';
import { usePreview } from './context';
import { useKept } from './memory';
import { ChangeList } from './edit/DraftChanges';
import { categoryLabel, EntityChip, FoldedKillers, GroupChip, KillerChip, selectClass, useLimitLabel, useRestrictionLabel, useTargetLabel } from './parts';
import { useAllowanceLabel } from '../allowances';
import { pooledRuleCategory } from '../../lib/ruleCategories';

const SHOWN = 30;
/** Longer lists of entries are folded. */
const LISTED = 24;

/** What the files changed since the reference, and what that amounts to for each killer. */
export function ChangesTab({ bases, baseControl }: { bases: readonly PreviewBase[]; /** In place of the choice of a reference. */ baseControl?: React.ReactNode }): React.JSX.Element {
  const { trial } = usePreview();
  return (
    <div className="space-y-4">
      {/* Without an account there is one reference: what the visitor started from. */}
      {baseControl ?? (!trial && <BaseSelect bases={bases} />)}
      <Changes />
    </div>
  );
}

/** Stands for the versions of the history, which have a list of their own. */
const FROM_HISTORY = 'history';

/** The reference of the comparison, which the marks of what changed follow in every place. */
function BaseSelect({ bases }: { bases: readonly PreviewBase[] }): React.JSX.Element {
  const { t, locale } = useI18n();
  const { base, go, history, preview } = usePreview();
  const [choosing, setChoosing] = useState(false);
  const chosen = isSnapshotId(base) ? base : null;
  const versions = history?.filter(({ id }) => id !== preview.snapshot.id) ?? [];
  const fromHistory = choosing || chosen !== null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
      <label className="flex flex-wrap items-center gap-2">
        {t('studio.base')}
        <select
          value={fromHistory ? FROM_HISTORY : (base ?? '')}
          disabled={bases.length === 0 && versions.length === 0 && !fromHistory}
          onChange={(e) => {
            const next = e.target.value;
            setChoosing(next === FROM_HISTORY);
            if (next !== FROM_HISTORY) go.select({ base: next as PreviewBase });
          }}
          className={`${selectClass} py-1.5 disabled:opacity-50`}
        >
          {!base && <option value="">{t('common.none')}</option>}
          {(bases.includes('saved') ? PREVIEW_BASES : COMPARE_BASES).map((option) => (
            <option key={option} value={option} disabled={!bases.includes(option)}>
              {t(`workspace.snapshot.${option}`)}
            </option>
          ))}
          <option value={FROM_HISTORY} disabled={versions.length === 0}>
            {t('workspace.history.choose')}
          </option>
        </select>
      </label>
      {fromHistory && (
        <select
          aria-label={t('workspace.history.heading')}
          value={chosen ?? ''}
          onChange={(e) => isSnapshotId(e.target.value) && go.select({ base: e.target.value })}
          className={`${selectClass} py-1.5`}
        >
          {/* One that is not in the list was deleted, or the list has not arrived. */}
          {!versions.some(({ id }) => id === chosen) && (
            <option value={chosen ?? ''} disabled>
              {t(chosen ? 'workspace.history.version' : 'workspace.history.chooseVersion')}
            </option>
          )}
          {versions.map(({ id, revision, createdAt }) => (
            <option key={id} value={id}>
              {t('workspace.revision', { revision })} · {formatDateTime(createdAt, locale)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function Changes(): React.JSX.Element {
  const { t } = useI18n();
  const { preview, base, baseName, comparison, comparisonError, gameLocale, ruleset, trial, local, editing } = usePreview();
  const authored = useMemo(() => (comparison ? analyzeChangeImpact(comparison.before, ruleset) : []), [comparison, ruleset]);
  const impact = useMemo(() => comparison && summarizeImpact(comparison.diff, comparison.before, ruleset), [comparison, ruleset]);
  if (!base) return <Notice>{t('workspace.compare.none')}</Notice>;
  if (comparisonError) return <Notice tone="warning">{comparisonError}</Notice>;
  if (!comparison || !impact) return <Loading label={t('common.loading')} />;
  const name = baseName(base);
  // Reasons are only known for the files that the draft started from, not for those of another base.
  const ownBase = base === 'saved' || base === 'start';
  const explanations = ownBase ? (editing?.changes.filter(isExplanationOnly) ?? []) : [];
  return (
    <div className="space-y-4">
      {/* The Studio says above what the baseline is. */}
      {!local && <p className="text-xs text-slate-400">{t('studio.changes.against', { base: name })}</p>}
      <Panel title={t('studio.changes.authored', { count: authored.length })} description={t('studio.changes.authoredNote')}>
        <AuthoredChanges changes={authored} />
      </Panel>
      {explanations.length > 0 && (
        <Panel title={t('studio.explanation.title', { count: explanations.length })} description={t('studio.explanation.note')}>
          <ChangeList changes={explanations} links />
        </Panel>
      )}
      <Panel title={t('studio.changes.effective')} description={t('studio.changes.effectiveNote')}>
        <dl className="mb-1 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-300">
          {(
            [
              ['matchups', impact.matchups],
              ['killersBanned', impact.banned],
              ['killersUnbanned', impact.unbanned],
            ] as const
          ).map(([key, killers]) => (
            <div key={key} className="flex gap-1.5">
              <dt className="text-slate-400">{t(`studio.changes.${key}`)}</dt>
              <dd className="font-bold text-slate-100">{killers.length}</dd>
            </div>
          ))}
        </dl>
        {impact.unavailable.length > 0 && <p className="text-xs text-slate-400">{t('studio.changes.unavailable', { count: impact.unavailable.length })}</p>}
        <PublicationReviewPanel
          review={comparison.review}
          locale={gameLocale}
          title={t('workspace.compare.title', { base: name })}
          description={t(local ? 'sandbox.effectNote' : trial ? 'editor.compareNote' : 'workspace.compare.note', { revision: preview.snapshot.revision })}
        />
        <RulesetDiffView diff={comparison.diff} locale={gameLocale} unavailable={impact.unavailable} />
      </Panel>
    </div>
  );
}

function AuthoredChanges({ changes }: { changes: AuthoredChange[] }): React.JSX.Element {
  const { t } = useI18n();
  const [all, setAll] = useKept('changes:all', false);
  if (changes.length === 0) return <p className="text-xs text-slate-400">{t('studio.changes.authoredNone')}</p>;
  return (
    <>
      <ul className="divide-y divide-slate-800/70">
        {(all ? changes : changes.slice(0, SHOWN)).map((change, index) => (
          <ChangeRow key={index} change={change} />
        ))}
      </ul>
      {changes.length > SHOWN && (
        <Button onClick={() => setAll(!all)}>{all ? t('review.showLess') : t('review.showAll', { count: changes.length })}</Button>
      )}
    </>
  );
}

/** Which outcomes are worth a line depends on the change: lifting a ban has no "already banned". */
function impactLabels({ change, rule }: AuthoredChange): [keyof ChangeImpact, string][] {
  if (rule.kind === 'limit' || rule.kind === 'require') {
    return [
      ['restricted', 'studio.impact.tightened'],
      ['relaxed', 'studio.impact.loosened'],
      ['stillProhibited', 'studio.impact.overruled'],
    ];
  }
  // A move between groups may change bans, combinations and limits alike.
  if (rule.kind === 'assignment') {
    return [
      ['restricted', 'studio.impact.tightened'],
      ['relaxed', 'studio.impact.loosened'],
    ];
  }
  // Exceptions and the pool permit; every other rule restricts.
  const loosens = (rule.kind === 'exception' || rule.kind === 'pool') === (change === 'added');
  return [
    ['restricted', 'studio.impact.newlyBanned'],
    ['relaxed', 'studio.impact.newlyAllowed'],
    ['stillProhibited', loosens ? 'studio.impact.stillBanned' : 'studio.impact.alreadyBanned'],
    ['stillAllowed', loosens ? 'studio.impact.stillAllowed' : 'studio.impact.exempted'],
  ];
}

const IMPACT_TONES: Record<keyof ChangeImpact, string> = {
  restricted: 'text-rose-300',
  relaxed: 'text-emerald-300',
  stillProhibited: 'text-slate-400',
  stillAllowed: 'text-slate-400',
};

/** What was added to or removed from a list, folded when it is long: a pool cutoff may move hundreds. */
function Entries({ rule, side, slugs }: { rule: AuthoredChange['rule']; side: 'added' | 'removed'; slugs: string[] }): React.JSX.Element | null {
  const { t } = useI18n();
  if (slugs.length === 0) return null;
  if (rule.kind === 'assignment' || (rule.kind === 'pool' && rule.category === 'killers')) {
    return (
      <div className="flex flex-wrap items-start gap-1">
        <span className="pt-1 text-slate-400">{t(rule.kind === 'pool' ? `studio.pool.${side}` : `studio.assignment.${side}`)}</span>
        <FoldedKillers slugs={slugs} />
      </div>
    );
  }
  const categoryOf = (slug: string): RuledCategory | undefined =>
    rule.kind === 'whitelist' ? rule.category : rule.kind === 'maps' ? 'maps' : rule.kind === 'pool' ? pooledRuleCategory(rule.category, slug) : undefined;
  const blacklist = rule.kind === 'maps' && rule.list === 'blacklist';
  const chips = slugs.map((slug) => {
    const category = categoryOf(slug);
    return category && <EntityChip key={slug} category={category} slug={slug} tone={(side === 'added') === blacklist ? 'banned' : 'allowed'} />;
  });
  const label =
    rule.kind === 'pool'
      ? t(`studio.pool.${side}`)
      : t(`studio.${blacklist ? 'blacklist' : 'whitelist'}.${side}`, { category: categoryLabel(t, rule.kind === 'whitelist' ? rule.category : 'maps') });
  if (slugs.length <= LISTED) {
    return (
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-slate-400">{label}</span>
        {chips}
      </div>
    );
  }
  return (
    <details>
      <summary className="cursor-pointer font-semibold text-sky-300 hover:text-sky-200">
        {label} {slugs.length}
      </summary>
      <div className="flex flex-wrap gap-1 pt-1.5">{chips}</div>
    </details>
  );
}

function ChangeRow({ change }: { change: AuthoredChange }): React.JSX.Element {
  const { t } = useI18n();
  const { nameOf, groupName } = usePreview();
  const restrictionLabel = useRestrictionLabel();
  const targetLabel = useTargetLabel();
  const limitLabel = useLimitLabel();
  const { file, layer, owner, rule, entries, rarities, values, impact } = change;
  const allowanceLabel = useAllowanceLabel();
  const label = () => {
    if (rule.kind === 'limit') return limitLabel(rule.limit, rule.key);
    switch (rule.kind) {
      case 'assignment':
        return t('studio.rule.assignment', { group: groupName(rule.group) });
      case 'maps':
        return t(rule.list === 'blacklist' ? 'studio.rule.mapsBanned' : 'studio.rule.maps');
      case 'killer_disabled':
        return t('studio.rule.killerDisabled');
      case 'pool':
        return t('studio.rule.pool', { category: t(`manage.poolCategory.${rule.category}`) });
      case 'exception':
        break;
      default:
        return restrictionLabel(rule);
    }
    const { restriction, slug, target } = rule;
    const entity =
      slug !== undefined &&
      restriction.kind !== 'combo' &&
      restriction.kind !== 'perk_repetition' &&
      restriction.kind !== 'blacklist' &&
      restriction.kind !== 'require'
        ? `${nameOf(restriction.category, slug)} — `
        : '';
    return `${entity}${t('manage.exceptionFor', { target: targetLabel(target) })} (${restrictionLabel(restriction)})`;
  };
  const limit = (value: number | null) => value ?? t('review.limit.none');
  const lines = impactLabels(change).filter(([outcome]) => impact[outcome].length > 0);
  return (
    <li className="space-y-1.5 py-2.5 text-xs text-slate-300">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={change.change === 'added' ? 'good' : change.change === 'removed' ? 'bad' : 'warning'}>{t(`studio.change.${change.change}`)}</Badge>
        {layer === 'group' && <GroupChip slug={owner!} />}
        {layer === 'killer' && <KillerChip slug={owner!} />}
        {layer === 'general' && <span className="font-semibold text-slate-200">{t('explorer.tab.general')}</span>}
        <span className="text-slate-100">{label()}</span>
        {values && (
          <span>
            {limit(values.before)} → <strong className="text-slate-100">{limit(values.after)}</strong>
          </span>
        )}
        <span className="font-mono text-xs text-slate-400">{file}</span>
      </div>
      {entries && (['added', 'removed'] as const).map((side) => <Entries key={side} rule={rule} side={side} slugs={entries[side]} />)}
      {rarities &&
        rule.kind === 'whitelist' &&
        (['added', 'removed'] as const).map(
          (side) =>
            rarities[side].length > 0 && (
              <p key={side}>
                <span className="text-slate-400">{t(`studio.whitelist.${side}`, { category: categoryLabel(t, rule.category) })}</span>{' '}
                {rarities[side].map(allowanceLabel).join(t('common.listSeparator'))}
              </p>
            ),
        )}
      {lines.length === 0 ? (
        <p className="text-slate-400">{t('studio.impact.none')}</p>
      ) : (
        <dl className="flex flex-wrap gap-x-5 gap-y-1.5">
          {lines.map(([outcome, key]) => (
            <div key={outcome} className="flex flex-wrap items-start gap-1.5">
              <dt className={`pt-1 font-semibold ${IMPACT_TONES[outcome]}`}>
                {t(key)}: {impact[outcome].length}
              </dt>
              <dd className={impact[outcome].length > 3 ? 'pt-1' : undefined}>
                <FoldedKillers slugs={impact[outcome]} open={3} />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}
