import React, { useMemo } from 'react';
import { groupPath, type RestrictionCheck, type RuledCategory, type RuleProvenance, type RuleStatus } from '@rbd/core';
import { useI18n } from '../../../i18n';
import { finalVerdicts } from '../../../lib/entityImpact';
import { RuleChecks, StatusBadge } from '../../RuleChecks';
import { Rich } from '../../Rich';
import { usePreview } from '../context';
import { KeptDetails } from '../memory';
import { FoldedKillers, HeadingEntity } from '../parts';

/**
 * The grounds of a ruling in words: whose rule does what, and whose exception lifts it. Why the
 * organizer wrote the rule is not guessed at. `killer` names the file of a killer's own rule.
 */
function useGrounds(): (status: RuleStatus, provenance: RuleProvenance | undefined, killer?: string) => string[] {
  const { t } = useI18n();
  const { ruleset, killerName, groupName } = usePreview();
  return (status, provenance, killer) => {
    if (status === 'out_of_pool') return [t('studio.edit.verdict.ground.pool')];
    const who = ({ layer, file }: RestrictionCheck) => {
      if (layer === 'general') return t('explorer.tab.general');
      if (layer === 'pool') return t('studio.edit.verdict.ground.pool');
      if (layer === 'hotfix') return t('manage.hotfix');
      if (layer === 'killer') return t('studio.edit.verdict.ground.killerRules', { name: killer === undefined ? '' : killerName(killer) });
      const group = ruleset.groups.find(({ slug }) => groupPath(slug) === file);
      return group ? groupName(group.slug) : file;
    };
    const grounds = (provenance?.checks ?? []).flatMap((check) => {
      const names = { who: who(check) };
      if (check.outcome === 'exempt') {
        const { killer: exempted, group } = check.exception ?? {};
        const target = exempted ? killerName(exempted) : group ? t('review.target.group', { group: groupName(group) }) : t('review.target.everyone');
        return [t('studio.edit.verdict.ground.exempt', { ...names, target })];
      }
      if (check.outcome === 'listed') return [t(`studio.edit.verdict.ground.${check.rarity === undefined ? 'listed' : 'rarityListed'}`, names)];
      const key = check.kind === 'no_item' ? 'noItem' : check.kind === 'rarity' || check.kind === 'whitelist' ? check.kind : 'banned';
      return [t(`studio.edit.verdict.ground.${key}`, names)];
    });
    return grounds.length > 0 ? [...new Set(grounds)] : [t('studio.edit.verdict.ground.none')];
  };
}

/** How one entity ends up once every file has had its say, next to the edits of those files. `user`: which side has it, where both can. */
export function FinalVerdict({ category, slug, user }: { category: RuledCategory; slug: string; user?: string }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, nameOf, killerName, groupName } = usePreview();
  const grounds = useGrounds();
  const { rows, baseline, combos } = useMemo(() => finalVerdicts(ruleset, category, slug), [ruleset, category, slug]);
  const count = (wanted: RuleStatus) => rows.filter(({ status }) => status === wanted).reduce((sum, { killers }) => sum + killers.length, 0);
  const title = t('studio.edit.verdict.title', { name: nameOf(category, slug) });
  const ruled = rows.map((row) => ({ ...row, said: grounds(row.status, row.provenance, row.killers[0]) }));
  // Builds for no particular killer are only worth a line of their own when they fare otherwise.
  const general = baseline && { ...baseline, said: grounds(baseline.status, baseline.provenance) };
  const repeated = !!general && ruled.length === 1 && ruled[0]!.status === general.status && ruled[0]!.said.join() === general.said.join();
  const detail = (status: RuleStatus, provenance: RuleProvenance | undefined, id: string) =>
    provenance?.checks?.length ? (
      <KeptDetails id={`verdict:${category}:${slug}:${id}`}>
        <summary className="cursor-pointer py-1 text-slate-400 hover:text-slate-200">{t('studio.edit.verdict.detail')}</summary>
        <div className="pt-1">
          <RuleChecks status={status} provenance={provenance} killerName={killerName} groupName={groupName} />
        </div>
      </KeptDetails>
    ) : null;
  return (
    <section aria-label={user ? `${title} (${user})` : title} className="space-y-2 rounded-xl border border-sky-500/30 bg-[#0b0f19] p-3 text-xs">
      <div role="status" className="space-y-1 text-slate-100">
        {user && <p className="font-bold text-sky-200">{user}</p>}
        <p className="font-bold">
          <Rich message="studio.edit.verdict.title" values={{ name: <HeadingEntity category={category} slug={slug} /> }} />
        </p>
        <p className="text-slate-300">{t('studio.edit.verdict.counts', { allowed: count('allowed'), banned: count('banned') + count('out_of_pool') })}</p>
      </div>
      <ul className="max-h-60 space-y-2 overflow-y-auto">
        {ruled.map(({ status, provenance, killers, said }) => (
          <li key={killers[0]} className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={status} />
              <span className="text-slate-200">{said.join(t('common.listSeparator'))}</span>
              <FoldedKillers slugs={killers} open={3} id={`killers:${category}:${slug}:${killers[0]}`} />
            </div>
            {detail(status, provenance, killers[0]!)}
          </li>
        ))}
      </ul>
      {general && !repeated && (
        <div className="space-y-1 border-t border-slate-800 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-400">{t('studio.edit.verdict.baseline')}</span>
            <StatusBadge status={general.status} />
            <span className="text-slate-200">{general.said.join(t('common.listSeparator'))}</span>
          </div>
          {detail(general.status, general.provenance, '')}
        </div>
      )}
      {combos > 0 && <p className="text-amber-200">{t('studio.edit.verdict.combos', { count: combos })}</p>}
    </section>
  );
}
