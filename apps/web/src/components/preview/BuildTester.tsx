import React, { useCallback, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { type AnyRuleset, type BuildLoadout, type BuildMode, type CompiledRuleset, validateBuild } from '@rbd/core';
import { AlertTriangle, CheckCircle2, Download, RotateCcw, Skull, User, Users } from 'lucide-react';
import { useI18n } from '../../i18n';
import { compareBuildValidity } from '../../lib/buildCheck';
import {
  createInitialBuild,
  describeViolationSource,
  effectiveMaxSurvivors,
  getSlotViolations,
  localizeViolation,
  MAX_SURVIVORS,
  MIN_SURVIVORS,
  normalizeRoster,
  type Roster,
  setSurvivorCount,
  switchBuildMode,
  updateRoster,
} from '../../lib/buildState';
import { useApp } from '../../lib/context';
import { useEntityView } from '../../lib/entityView';
import { clearPlayer, getRuleKillerSlug, type PlayerRef, setPlayerLabel } from '../../lib/loadout';
import { EntityViewSwitch } from '../EntityViewSwitch';
import { ExportSheetDialog, type ExportSheetDialogProps } from '../ExportSheetDialog';
import { LoadoutCard, SlotButton } from '../LoadoutCard';
import { SlotPickerModal } from '../SlotPickerModal';
import { Button, Notice } from '../ui';
import { KILLER_CHARACTER_SLOT, useSlotPicker } from '../useSlotPicker';
import { Segmented } from './parts';

/** A build on trial. Kept by the page, so that it survives a look at another tab. */
export interface TestBuild {
  build: BuildLoadout;
  /** Players the current mode does not show. */
  roster: Roster;
}

export const createTestBuild = (): TestBuild => ({ build: createInitialBuild('solo_killer'), roster: normalizeRoster(null) });

/** The same build against another killer. Power add-ons of the previous killer are dropped. */
export function againstKiller({ build, roster }: TestBuild, killerSlug: string): TestBuild {
  if (getRuleKillerSlug(build) === killerSlug) return { build, roster };
  if (build.mode !== 'solo_killer' && build.mode !== 'full_squad') {
    return { build: { ...build, againstKillerSlug: killerSlug }, roster };
  }
  const { powerAddons } = getCatalog();
  const addons = build.killer.addons.map((addon) => (addon && powerAddons[addon]?.killerSlug === killerSlug ? addon : null));
  return { build: { ...build, killer: { ...build.killer, killerSlug, addons } }, roster };
}

const MODES = [
  ['solo_killer', Skull],
  ['solo_survivor', User],
  ['survivor_squad', Users],
] as const satisfies readonly (readonly [BuildMode, unknown])[];

export interface BuildTesterProps {
  ruleset: AnyRuleset;
  value: TestBuild;
  onChange: (value: TestBuild) => void;
  /** The killer or opponent changed inside the build; `null` for none in particular. */
  onKiller?: (slug: string | null) => void;
  /** The build is always about one killer, so the opponent cannot be left open. */
  killerRequired?: boolean;
  /** A reference version: tells whether the build used to be legal. */
  before?: { ruleset: CompiledRuleset; label: string } | null;
  /** Offers the Build Sheet, as players would get it. */
  sheetOwner?: string;
}

/** Checks a loadout or a Survivor team against a ruleset, as the Build Crafter does. */
export function BuildTester({ ruleset, value, onChange, onKiller, killerRequired, before, sheetOwner }: BuildTesterProps): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const catalog = getCatalog();
  const { build, roster } = value;
  const [view, setView] = useEntityView('crafter');
  const [hideBanned, setHideBanned] = useState(false);
  const [exporting, setExporting] = useState(false);
  const validation = useMemo(() => validateBuild(build, ruleset, catalog, { locale: gameLocale }), [build, ruleset, catalog, gameLocale]);
  const { violations } = validation;
  const regression = useMemo(() => (before ? compareBuildValidity(build, violations, before.ruleset) : null), [build, violations, before]);

  const onBuild = useCallback(
    (next: BuildLoadout) => {
      onChange({ build: next, roster });
      const killer = getRuleKillerSlug(next);
      if (killer !== getRuleKillerSlug(build)) onKiller?.(killer);
    },
    [onChange, onKiller, roster, build],
  );
  const picker = useSlotPicker({ build, onBuild, violations, gameLocale, opponentRequired: killerRequired });
  const closeExport = useCallback(() => setExporting(false), []);

  const sheet: ExportSheetDialogProps['sheet'] | null = useMemo(() => {
    if (!exporting) return null;
    return {
      build,
      locale: gameLocale,
      balancing: {
        orgName: sheetOwner,
        rulesetSlug: ruleset.slug,
        rulesetName: resolveLocalizedText(ruleset.name, gameLocale) || ruleset.slug,
        versionTag: t('preview.badge'),
      },
      validation,
      compliance: {
        status: violations.length > 0 ? 'violations' : 'compliant',
        violationCount: violations.length,
        summaryMessages: violations.slice(0, 4).map((violation) => localizeViolation(t, violation)),
      },
      catalog,
    };
  }, [exporting, build, validation, violations, ruleset, gameLocale, sheetOwner, catalog, t]);

  const card = (player: PlayerRef) => (
    <LoadoutCard
      key={`${player.role}-${player.survivorIndex ?? 0}`}
      build={build}
      player={player}
      violations={violations}
      gameLocale={gameLocale}
      view={view}
      onChangePlayerLabel={(label) => onBuild(setPlayerLabel(build, player, label))}
      onClear={() => onBuild(clearPlayer(build, player))}
      onPickSlot={picker.setActiveSlot}
    />
  );
  const opponent = getRuleKillerSlug(build);
  const opponentEntity = opponent ? catalog.killers[opponent] : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={t('studio.build.mode')}
          value={build.mode}
          onChange={(mode) => onChange({ build: switchBuildMode(build, mode, roster), roster: updateRoster(roster, build) })}
          options={MODES.map(([mode, Icon]) => ({
            value: mode as BuildMode,
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Icon className="h-3.5 w-3.5" />
                {t(`crafter.mode.${mode}`)}
              </span>
            ),
          }))}
        />
        {'survivors' in build && (
          <span className="inline-flex items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-400">{t('crafter.survivor.teamSize')}</span>
            <Segmented
              label={t('crafter.survivor.teamSize')}
              value={String(build.survivors.length)}
              onChange={(next) => onChange(setSurvivorCount(build, roster, Number(next)))}
              options={Array.from({ length: MAX_SURVIVORS - MIN_SURVIVORS + 1 }, (_, i) => {
                const count = MIN_SURVIVORS + i;
                // Over the ruleset limit stays selectable and is flagged; the size is never changed automatically.
                const overLimit = count > effectiveMaxSurvivors(ruleset, opponent);
                return {
                  value: String(count),
                  label: (
                    <span className="inline-flex items-center gap-1">
                      {t('crafter.survivor.teamSizeCount', { count })}
                      {overLimit && (
                        <AlertTriangle className="h-3 w-3 text-amber-400" aria-label={t('crafter.survivor.overLimit', { limit: effectiveMaxSurvivors(ruleset, opponent) })} />
                      )}
                    </span>
                  ),
                };
              })}
            />
          </span>
        )}
        <EntityViewSwitch view={view} onChange={setView} />
        <Button
          icon={RotateCcw}
          onClick={() => {
            const count = 'survivors' in build ? build.survivors.length : MAX_SURVIVORS;
            const empty = {
              build: createInitialBuild(build.mode, undefined, count),
              roster: normalizeRoster(count !== MAX_SURVIVORS ? { survivorCount: count } : null),
            };
            onChange(opponent ? againstKiller(empty, opponent) : empty);
          }}
        >
          {t('crafter.actions.reset')}
        </Button>
        {sheetOwner !== undefined && (
          <Button icon={Download} onClick={() => setExporting(true)}>
            {t('crafter.actions.exportPng')}
          </Button>
        )}
      </div>

      {regression?.newlyInvalid && before && (
        <Notice tone="error" title={t('studio.build.newlyInvalid', { base: before.label })}>
          <p>{t('studio.build.newlyInvalidNote')}</p>
        </Notice>
      )}
      {regression?.newlyValid && before && <Notice title={t('studio.build.newlyValid', { base: before.label })} />}

      <section
        aria-live="polite"
        className={`rounded-xl border p-3 text-xs ${
          violations.length > 0 ? 'border-rose-500/40 bg-rose-950/20' : 'border-emerald-500/40 bg-emerald-950/20'
        }`}
      >
        {violations.length === 0 ? (
          <p className="flex items-center gap-2 font-semibold text-emerald-200">
            <CheckCircle2 className="h-4 w-4" />
            {t('crafter.status.compliant')}
          </p>
        ) : (
          <>
            <h3 className="mb-2 flex items-center gap-2 font-bold text-rose-200">
              <AlertTriangle className="h-4 w-4" />
              {t('crafter.violations.heading')} ({violations.length})
            </h3>
            <ul className="space-y-1.5">
              {violations.map((violation, index) => {
                const source = describeViolationSource(t, violation, ruleset, opponent, gameLocale);
                return (
                  <li key={index} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/20 bg-[#140d14] px-3 py-2 text-rose-100">
                    <span>{localizeViolation(t, violation)}</span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      {regression?.added.includes(violation) && (
                        <span className="rounded bg-amber-500 px-1.5 py-0.5 text-xs font-bold text-slate-950">{t('studio.build.new')}</span>
                      )}
                      {source && (
                        <span className="wrap-anywhere rounded border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-xs text-slate-300">
                          {t('crafter.violationSource.label', { source })}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      <div className="space-y-3">
        {build.mode === 'solo_killer' || build.mode === 'full_squad' ? (
          card({ role: 'killer' })
        ) : (
          <div className="loadout-opponent grid rounded-2xl border border-slate-800 bg-[#111623] p-4">
            <SlotButton
              kind="character"
              label={t('crafter.survivor.againstKiller')}
              emptyLabel={t('crafter.survivor.anyKiller')}
              content={
                opponent
                  ? { category: 'killer', slug: opponent, role: 'killer', name: opponentEntity ? resolveEntityName(opponentEntity, gameLocale) : opponent }
                  : null
              }
              violations={getSlotViolations(violations, KILLER_CHARACTER_SLOT)}
              onClick={() => picker.setActiveSlot(KILLER_CHARACTER_SLOT)}
            />
          </div>
        )}
        {build.mode === 'solo_survivor' && card({ role: 'survivor', survivorIndex: 0 })}
        {'survivors' in build && build.survivors.map((_, survivorIndex) => card({ role: 'survivor', survivorIndex }))}
      </div>

      <SlotPickerModal
        config={picker.config}
        ruleset={ruleset}
        gameLocale={gameLocale}
        hideBanned={hideBanned}
        onToggleHideBanned={setHideBanned}
        onClose={picker.close}
      />
      {sheet && <ExportSheetDialog sheet={sheet} onClose={closeExport} />}
    </div>
  );
}
