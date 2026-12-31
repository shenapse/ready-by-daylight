import React, { useMemo, useState } from 'react';
import { composeGroupEffect, isEmptyDelta, RULE_CATEGORIES } from '@rbd/core';
import { useI18n } from '../../i18n';
import { loadDisplayScale, saveDisplayScale } from '../../lib/displayScale';
import { useEntityView } from '../../lib/entityView';
import { GENERAL_RULE_CATEGORIES } from '../../lib/ruleCategories';
import { loadRuleListMode, type RuleListMode, type RuleView, saveRuleListMode } from '../../lib/ruleViews';
import { GroupDeltaSummary } from '../GroupDeltaSummary';
import { RuleSectionsPanel } from '../RuleSectionsPanel';
import { Notice } from '../ui';
import { usePreview } from './context';
import { useKept } from './memory';

/** The two ways to read what a group results in. */
export const GROUP_RESULTS = ['changes', 'effective'] as const;
export type GroupResult = (typeof GROUP_RESULTS)[number];

const nothing = () => undefined;

/**
 * What the General rules and one group amount to together, and how that differs from the General rules
 * alone: as participants read it, but whatever the ruleset publishes, since only its authors see this.
 * Links between the differences and the whole rules change `result`.
 */
export function GroupEffectPanel({ slug, result, onResultChange }: { slug: string; result: GroupResult; onResultChange: (result: GroupResult) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, groupName, groupColor, gameLocale } = usePreview();
  // Not `groupEffectOf`, which keeps to what is public.
  const { scope, delta } = useMemo(() => composeGroupEffect(ruleset, slug), [ruleset, slug]);
  const [name, color] = [groupName(slug), groupColor(slug)];
  const comparison = useMemo(() => ({ name, color, delta }), [name, color, delta]);
  const hasMembers = (ruleset.groups.find((group) => group.slug === slug)?.killerSlugs.length ?? 0) > 0;
  // Shared by all groups, so that moving to another keeps the view.
  const [view, setView] = useKept<RuleView>('group-effect:view', 'killer');
  const [mode, setMode] = useKept<RuleListMode>('group-effect:mode', loadRuleListMode());
  const [query, setQuery] = useKept('group-effect:query', '');
  const [scale, setScale] = useState(() => loadDisplayScale('explorer'));
  const [entityView, setEntityView] = useEntityView('explorer');
  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-400">{t('studio.groups.effectNote')}</p>
      {!hasMembers && <Notice>{t('studio.groups.effectNoMembers')}</Notice>}
      {result === 'changes' && isEmptyDelta(delta) ? (
        // Without a difference there is no list, only the word that there is none.
        <GroupDeltaSummary comparison={comparison} onOpen={nothing} />
      ) : (
        <RuleSectionsPanel
          scope={scope}
          // Power add-ons are those of its killers, so a group without any has none.
          categories={hasMembers ? RULE_CATEGORIES : GENERAL_RULE_CATEGORIES}
          comparison={comparison}
          view={view}
          onViewChange={setView}
          mode={mode}
          onModeChange={(next) => {
            setMode(next);
            saveRuleListMode(next);
          }}
          changesOnly={result === 'changes'}
          onChangesOnlyChange={(changesOnly) => onResultChange(changesOnly ? 'changes' : 'effective')}
          changesSwitch={false}
          query={query}
          onQueryChange={setQuery}
          scale={scale}
          onScaleChange={(next) => {
            setScale(next);
            saveDisplayScale('explorer', next);
          }}
          entityView={entityView}
          onEntityViewChange={setEntityView}
          gameLocale={gameLocale}
        />
      )}
    </div>
  );
}
