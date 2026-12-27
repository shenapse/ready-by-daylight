import React from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { COMBO_KINDS, type ComboKind } from '@rbd/core';
import { ChevronRight, ScrollText } from 'lucide-react';
import { useI18n } from '../../i18n';
import { GENERAL_SECTIONS, type GeneralSection } from '../../lib/projectPreview';
import { type RuleView, VIEW_CATEGORIES } from '../../lib/ruleViews';
import { CollapsibleNotes } from '../CollapsibleNotes';
import { Panel } from '../ui';
import { AuthoredRules } from './AuthoredRules';
import { usePreview } from './context';
import { NotesEditor } from './edit/NotesEditor';
import { isRuleView, ScopeRulesEditor } from './edit/RuleEditor';
import { categoryLabel } from './parts';
import { RuleCard, useBlockSummary } from './RuleCard';
import { SectionNav } from './SectionNav';

/** The rules of every match: what `general.yaml` sets, to edit part by part, or as written. */
export function GeneralTab(): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, search, go, editing, gameLocale } = usePreview();
  if (!editing) {
    return (
      <Panel title={t('studio.place.general')} icon={ScrollText} description={t('studio.edit.generalNote')}>
        <CollapsibleNotes text={resolveLocalizedText(ruleset.general.notes, gameLocale)} />
        <AuthoredRules rules={ruleset.general} />
      </Panel>
    );
  }
  const section = search.generalSection ?? 'basics';
  const open = (next: GeneralSection) => go.select({ generalSection: next === 'basics' ? undefined : next });
  return (
    <div className="space-y-4">
      <Panel title={t('studio.edit.generalHeading')} icon={ScrollText} description={t('studio.edit.generalNote')} />
      <SectionNav place={{ kind: 'general' }} sections={GENERAL_SECTIONS} value={section} onChange={open} />
      {/* Nothing typed in one part belongs to the next. */}
      <div key={section} className="space-y-3">
        {section === 'basics' && (
          <>
            <RuleCard title={t('studio.edit.notes')}>
              <NotesEditor scope={{ kind: 'general' }} />
            </RuleCard>
            <GeneralSummary onOpen={open} />
          </>
        )}
        {(isRuleView(section) || section === 'limits') && <ScopeRulesEditor scope={{ kind: 'general' }} section={section} />}
      </div>
    </div>
  );
}

const SIDE_OF_COMBO: Record<ComboKind, RuleView> = { killerCombos: 'killer', survivorCombos: 'survivor', survivorTeamCombos: 'survivor' };

/** How much each part holds, and a way there. */
function GeneralSummary({ onOpen }: { onOpen: (section: GeneralSection) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset } = usePreview();
  const { general } = ruleset;
  const summary = useBlockSummary();
  const counted = (count: number) => (count > 0 ? t('studio.card.banned', { count }) : t('studio.card.nothing'));
  const { teamConstraints: limits, killerConstraints } = general;
  const limitCount =
    Number(limits?.maxSurvivors !== undefined) +
    Number(limits?.maxPerksPerSurvivor !== undefined) +
    Number(limits?.maxTotalPerks !== undefined) +
    Number(limits?.maxPerkRepetition !== undefined) +
    new Set([
      ...Object.keys(limits?.perkRepetitionOverrides ?? {}),
      ...(limits?.perkRepetitionExceptions ?? []).map((ex) => ex.slug),
    ]).size +
    Object.keys(limits?.itemTypeCaps ?? {}).length +
    Number(killerConstraints?.maxPerks !== undefined) +
    Number(killerConstraints?.maxPowerAddons !== undefined);
  const linesOf = (section: GeneralSection): [string, string][] => {
    if (!isRuleView(section)) return [[t('studio.teamLimits'), limitCount > 0 ? t('studio.general.limits', { count: limitCount }) : t('studio.card.nothing')]];
    const combos = COMBO_KINDS.filter((kind) => SIDE_OF_COMBO[kind] === section);
    return [
      ...VIEW_CATEGORIES[section].filter((category) => category !== 'killer_power_addons').map((category): [string, string] => [categoryLabel(t, category), summary(general.rules[category])]),
      ...(combos.length > 0 ? [[t('manage.section.combos'), counted(combos.reduce((sum, kind) => sum + general[kind].length, 0))] as [string, string]] : []),
    ];
  };
  return (
    <RuleCard title={t('studio.general.summary')}>
      <ul className="grid gap-2 sm:grid-cols-2">
        {GENERAL_SECTIONS.filter((section) => section !== 'basics').map((section) => (
          <li key={section}>
            <button
              type="button"
              onClick={() => onOpen(section)}
              className="flex h-full w-full items-start gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-left transition hover:border-sky-500/60"
            >
              <span className="min-w-0 flex-1 space-y-1">
                <span className="block font-bold text-slate-100">{t(`studio.section.${section}`)}</span>
                {linesOf(section).map(([label, value]) => (
                  <span key={label} className="flex flex-wrap justify-between gap-x-3 text-slate-400">
                    <span>{label}</span>
                    <span className="text-slate-200">{value}</span>
                  </span>
                ))}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </RuleCard>
  );
}
