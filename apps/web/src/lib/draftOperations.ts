import type { GameCatalog, LocalizedText } from '@rbd/catalog';
import {
  type BalancingFileMap,
  catalogOfFiles,
  deleteGroup,
  type KillerGroupsPatch,
  type KillerSettingsPatch,
  mutateCatalogVersion,
  mutateComboRule,
  mutateEntityRule,
  mutateGeneralNotes,
  mutateGroup,
  mutateKillerConstraints,
  mutateKillerGroups,
  mutateKillerSettings,
  mutatePoolCutoff,
  mutatePoolEntries,
  mutateRarityBan,
  mutateReason,
  mutateRequirement,
  mutateRuleException,
  mutateRuleList,
  mutateTeamConstraints,
} from '@rbd/core';
import type { DraftEdit } from './projectDraft';

// What an edit does, as data: the browser can keep it, and it can be done again to other files.

/**
 * Everything the editor can do to the files. Drafts in people's browsers hold these names and
 * arguments. One that no longer leads to the files it once did is still restored, but only as those
 * files: see `restoredEdit`.
 */
const OPERATIONS = {
  poolCutoff: mutatePoolCutoff,
  poolEntries: mutatePoolEntries,
  group: mutateGroup,
  deleteGroup: (files: BalancingFileMap, { groupSlug }: { groupSlug: string }) => deleteGroup(files, groupSlug),
  generalNotes: (files: BalancingFileMap, { notes }: { notes: LocalizedText | null }, catalog: GameCatalog) => mutateGeneralNotes(files, notes, catalog),
  killerGroups: (files: BalancingFileMap, { killerSlug, ...patch }: { killerSlug: string } & KillerGroupsPatch, catalog: GameCatalog) =>
    mutateKillerGroups(files, killerSlug, patch, catalog),
  killerSettings: (files: BalancingFileMap, { killerSlug, ...patch }: { killerSlug: string } & KillerSettingsPatch, catalog: GameCatalog) =>
    mutateKillerSettings(files, killerSlug, patch, catalog),
  // Any version of the software, not only those up to the locked one.
  catalogVersion: (files: BalancingFileMap, { version }: { version: string }) => mutateCatalogVersion(files, version),
  entityRule: mutateEntityRule,
  rarityBan: mutateRarityBan,
  ruleList: mutateRuleList,
  ruleException: mutateRuleException,
  requirement: mutateRequirement,
  comboRule: mutateComboRule,
  teamConstraints: mutateTeamConstraints,
  killerConstraints: mutateKillerConstraints,
  reason: mutateReason,
};

type Operations = typeof OPERATIONS;

export type DraftOperation = { [Name in keyof Operations]: { op: Name; args: Parameters<Operations[Name]>[1] } }[keyof Operations];

export function runOperations(files: BalancingFileMap, operations: readonly DraftOperation[]): BalancingFileMap {
  return operations.reduce((current, { op, args }) => {
    if (!Object.hasOwn(OPERATIONS, op)) throw new Error(`Unknown edit "${op}".`);
    const run = OPERATIONS[op] as (files: BalancingFileMap, args: unknown, catalog: GameCatalog) => BalancingFileMap;
    return run(current, args, catalogOfFiles(current));
  }, files);
}

export const editOf = (label: string, operations: readonly DraftOperation[]): DraftEdit => ({
  label,
  operations,
  mutate: (files) => runOperations(files, operations),
});
