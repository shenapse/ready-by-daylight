import { createContext, useCallback, useContext, useMemo } from 'react';
import type { HistoryState } from '@tanstack/react-router';
import { type GameCatalog, getCatalog, resolveLocalizedText } from '@rbd/catalog';
import {
  buildHealthReport,
  type CompareTarget,
  type CompiledRuleset,
  entityName,
  type HealthReport,
  type RuledCategory,
} from '@rbd/core';
import { useI18n } from '../../i18n';
import type { DraftChange, EntryReasons } from '../../lib/draftChanges';
import type { DraftOperation } from '../../lib/draftOperations';
import type { ProjectDraft } from '../../lib/projectDraft';
import {
  type ChangeIndex,
  entityPlace,
  indexChanges,
  type MembershipMap,
  membershipMap,
  type PreviewBase,
  type PreviewSearch,
  type PreviewTab,
  snapshotLabel,
} from '../../lib/projectPreview';
import { askReveal } from '../../lib/reveal';
import type { EditBlocker } from '../../lib/projects';
import type { HistorySnapshot, ProjectComparison, ProjectDetail, ProjectPreviewResponse } from '../../lib/types';
import type { PendingInputs } from './edit/pending';

/** Moves around the preview. Each leads to a tab and leaves the other selections alone. */
export interface PreviewNavigation {
  tab: (tab: PreviewTab) => void;
  killer: (slug: string) => void;
  group: (slug: string) => void;
  entity: (category: RuledCategory, slug: string) => void;
  /** Opens the Compare tab with this as the base. */
  compareFrom: (target: CompareTarget) => void;
  /**
   * Opens any other place, also the player view: a new history entry, so that Back leads here again.
   * `card` is one of that place to unfold and bring into view: see `ruleCardId`.
   */
  open: (next: Partial<PreviewSearch>, card?: string) => void;
  /** Changes a selection inside the open tab: no new history entry, and the page does not scroll. */
  select: (next: Partial<PreviewSearch>) => void;
}

/**
 * The moves of the page, which both editors share: they differ only in the address they write to.
 * The page scrolls by itself (`usePlaceScroll`): the router would go to the top of the whole site.
 * `compare` takes the new base of the comparison, which is not in the address.
 */
export function previewNavigation(
  update: (next: Partial<PreviewSearch>, options: { replace: boolean; resetScroll: boolean; state?: HistoryState }) => void,
  compare: (target: CompareTarget) => void,
): PreviewNavigation {
  const open = (next: Partial<PreviewSearch>, card?: string) =>
    update(next, { replace: false, resetScroll: false, ...(card !== undefined && { state: askReveal(card, next) }) });
  return {
    // Only the author view has places.
    tab: (tab) => open({ tab: tab === 'overview' ? undefined : tab, mode: undefined }),
    killer: (killer) => open({ tab: 'killers', killer }),
    group: (group) => open({ tab: 'groups', group }),
    entity: (category, entity) => open(entityPlace(category, entity)),
    compareFrom: (target) => {
      compare(target);
      open({ tab: 'compare' });
    },
    open,
    select: (next) => update(next, { replace: true, resetScroll: false }),
  };
}

/** Present while the files are being edited; everything on display is then the unsaved draft. */
export interface PreviewEditing {
  /** The game data the ruleset is locked to: only what it knows can be added. */
  catalog: GameCatalog;
  /** Runs one named edit of the files; `false` when it was refused, which has been reported. */
  apply: (label: string, operations: readonly DraftOperation[]) => boolean;
  /** The ruleset the draft would become with an edit; `null` when it would have errors. Throws like the edit itself. */
  compile: (operations: readonly DraftOperation[]) => CompiledRuleset | null;
  /** The reasons that the draft's files give for their bans. */
  reasons: EntryReasons;
  /** What forms hold that is not in the draft yet. */
  pending: PendingInputs;
  /** What the draft on display changes in the saved files. */
  changes: readonly DraftChange[];
  /** The edits of the draft, oldest first. */
  steps?: ProjectDraft['steps'];
  /** Takes one of these changes back. */
  takeBack: (id: string) => Promise<void>;
}

export interface PreviewContextValue {
  project: ProjectDetail;
  preview: ProjectPreviewResponse;
  ruleset: CompiledRuleset;
  search: PreviewSearch;
  health: HealthReport;
  /** What is wrong with the newest files, when the displayed version is an older one. */
  sourceHealth: HealthReport | null;
  membership: MembershipMap;
  base: PreviewBase | null;
  /** What a reference is called. */
  baseName: (base: PreviewBase) => string;
  /** The versions to choose a reference from; `null` where there are none, and until they are loaded. */
  history: readonly HistorySnapshot[] | null;
  /** `null` while it loads, when it failed, and when there is nothing to compare with. */
  comparison: ProjectComparison | null;
  comparisonError: string | null;
  changes: ChangeIndex;
  gameLocale: string;
  go: PreviewNavigation;
  editing: PreviewEditing | null;
  /** Why this project cannot be edited here, if so. */
  editBlocker: EditBlocker | null;
  /** Editing without an account: there is no project, and so no revision, behind the files. */
  trial: boolean;
  /** The folder of a local `rbd serve`: it is only reviewed here, and has no project either. */
  local: boolean;
  /** Opens a line of the files, where they can be seen. */
  openFile: ((file: string, line?: number) => void) | null;
  killerName: (slug: string) => string;
  groupName: (slug: string) => string;
  groupColor: (slug: string) => string | undefined;
  nameOf: (category: RuledCategory, slug: string) => string;
}

export type PreviewInput = Pick<
  PreviewContextValue,
  'project' | 'preview' | 'search' | 'base' | 'comparison' | 'comparisonError' | 'gameLocale' | 'go'
> &
  Partial<Pick<PreviewContextValue, 'editing' | 'editBlocker' | 'trial' | 'local' | 'openFile' | 'history'>>;

/** Derives everything the tabs share. */
export function usePreviewModel(input: PreviewInput): PreviewContextValue {
  const { preview, comparison, gameLocale } = input;
  const { ruleset, diagnostics, sourceSnapshot, sourceDiagnostics } = preview;
  const health = useMemo(() => buildHealthReport(ruleset, diagnostics), [ruleset, diagnostics]);
  const sourceHealth = useMemo(
    () => (sourceSnapshot && !sourceSnapshot.valid ? buildHealthReport(null, sourceDiagnostics) : null),
    [sourceSnapshot, sourceDiagnostics],
  );
  const membership = useMemo(() => membershipMap(ruleset), [ruleset]);
  const changes = useMemo(() => indexChanges(comparison?.diff), [comparison]);
  const names = useMemo(() => {
    const catalog = getCatalog();
    const groups = new Map(ruleset.groups.map((group) => [group.slug, group]));
    return {
      killerName: (slug: string) => entityName(catalog, 'killer', slug, gameLocale),
      groupName: (slug: string) => resolveLocalizedText(groups.get(slug)?.name, gameLocale) || slug,
      groupColor: (slug: string) => groups.get(slug)?.color,
      nameOf: (category: RuledCategory, slug: string) =>
        entityName(catalog, category === 'maps' ? 'map' : category, slug, gameLocale),
    };
  }, [ruleset, gameLocale]);
  const { t } = useI18n();
  const history = input.history ?? null;
  const baseName = useCallback((base: PreviewBase) => snapshotLabel(t, base, history), [t, history]);
  return { ...input, history, baseName, editing: input.editing ?? null, editBlocker: input.editBlocker ?? null, trial: input.trial ?? false, local: input.local ?? false, openFile: input.openFile ?? null, ruleset, health, sourceHealth, membership, changes, ...names };
}

export const PreviewContext = createContext<PreviewContextValue | null>(null);

export function usePreview(): PreviewContextValue {
  const value = useContext(PreviewContext);
  if (!value) throw new Error('usePreview needs a PreviewContext');
  return value;
}
