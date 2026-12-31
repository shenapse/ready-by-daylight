import type { CompiledKiller, CompiledRuleset, PoolCategory } from '@rbd/core';
import { useI18n } from '../../../i18n';
import type { DraftOperation } from '../../../lib/draftOperations';
import { exclusiveWithOf, poolShifts } from '../../../lib/ruleEditing';
import { type ConfirmEffect, type ConfirmRequest, useConfirm } from '../../ConfirmDialog';
import { usePreview } from '../context';
import { pooledRuleCategory } from '../../../lib/ruleCategories';

/** Names shown of a longer list of changes. */
const NAMED = 8;

/** "Dead Hard, Lithe +3" */
export function useNameList(): (names: readonly string[]) => string {
  const { t } = useI18n();
  return (names) => names.slice(0, NAMED).join(t('common.listSeparator')) + (names.length > NAMED ? ` +${names.length - NAMED}` : '');
}

export interface Question extends Pick<ConfirmRequest, 'body' | 'confirm' | 'danger'> {
  /** Defaults to the name of the edit. */
  title?: string;
}

/**
 * Edits with far-reaching effects. Each compiles the draft with the edit first, and asks with what it
 * found. An edit that is not possible is left to `apply`, which reports it.
 */
export function useConfirmedEdits() {
  const { t } = useI18n();
  const { ruleset, editing, killerName, groupName, nameOf } = usePreview();
  const confirm = useConfirm();
  const listed = useNameList();

  /** Asks when there are effects, or when they cannot be told because the draft has errors. */
  const ask = async (label: string, operations: readonly DraftOperation[], effects: (after: CompiledRuleset) => ConfirmEffect[], question: Question): Promise<boolean> => {
    if (!editing) return false;
    let found: ConfirmEffect[] | null;
    try {
      const after = editing.compile(operations);
      found = after && effects(after);
    } catch {
      return editing.apply(label, operations);
    }
    const { title = t('studio.edit.confirm.title', { label }), ...rest } = question;
    if (found?.length !== 0 && !(await confirm({ title, effects: found ?? [{ text: t('studio.edit.confirm.unknown') }], ...rest }))) return false;
    return editing.apply(label, operations);
  };

  const nameIn = (category: PoolCategory, slug: string) => {
    const ruled = pooledRuleCategory(category, slug);
    return ruled ? nameOf(ruled, slug) : killerName(slug);
  };

  return {
    /** An edit that may move content in or out of the pool. */
    pool: (label: string, operations: readonly DraftOperation[], question: Partial<Question> = {}) =>
      ask(
        label,
        operations,
        (after) =>
          poolShifts(ruleset, after).flatMap(({ category, left, joined }) =>
            (
              [
                ['left', 'bad', left],
                ['joined', 'good', joined],
              ] as const
            ).flatMap(([side, tone, slugs]) =>
              slugs.length === 0
                ? []
                : [
                    {
                      tone,
                      text: t(`studio.edit.confirm.pool.${side}`, {
                        category: t(`manage.poolCategory.${category}`),
                        count: slugs.length,
                        names: listed(slugs.map((slug) => nameIn(category, slug))),
                      }),
                    },
                  ],
            ),
          ),
        { body: t('studio.edit.confirm.pool.note'), confirm: t('studio.edit.confirm.pool.apply'), ...question },
      ),

    /** An edit that decides on the maps of one killer as a whole. */
    killerMaps: (label: string, operations: readonly DraftOperation[], killer: CompiledKiller, question: Question) =>
      ask(
        label,
        operations,
        (after) => {
          const [before, next] = [killer.maps.allowed, after.killers[killer.killerSlug]?.maps.allowed ?? []];
          const names = (slugs: string[]) => ({ count: slugs.length, names: listed(slugs.map((slug) => nameOf('maps', slug))) });
          const banned = before.filter((slug) => !next.includes(slug));
          const allowed = next.filter((slug) => !before.includes(slug));
          return [
            ...(banned.length > 0 ? [{ tone: 'bad' as const, text: t('studio.edit.confirm.maps.banned', names(banned)) }] : []),
            ...(allowed.length > 0 ? [{ tone: 'good' as const, text: t('studio.edit.confirm.maps.allowed', names(allowed)) }] : []),
          ];
        },
        question,
      ),

    /** Puts killers in a group, once {@link leaving} has shown what that takes them out of. */
    joinGroups(killerSlugs: readonly string[], groupSlug: string): boolean {
      if (!editing) return false;
      const label = t('studio.edit.did.member.add', { killer: listed(killerSlugs.map(killerName)), group: groupName(groupSlug) });
      return editing.apply(
        label,
        killerSlugs.map((killerSlug) => ({ op: 'killerGroups', args: { killerSlug, add: [groupSlug] } })),
      );
    },

    /** Which groups the killers would leave by joining one. */
    leaving(killerSlugs: readonly string[], groupSlug: string): ConfirmEffect[] {
      const excluded = exclusiveWithOf(ruleset, groupSlug);
      return killerSlugs.flatMap((slug) => {
        const left = (ruleset.killers[slug]?.groupSlugs ?? []).filter((other) => excluded.includes(other));
        return left.length === 0
          ? []
          : [{ tone: 'bad' as const, text: t('studio.edit.confirm.move.leaves', { killer: killerName(slug), left: left.map(groupName).join(t('common.listSeparator')) }) }];
      });
    },

    /** Puts a killer in a group. Asks first when that takes it out of others. */
    async joinGroup(killerSlug: string, groupSlug: string): Promise<boolean> {
      if (!editing) return false;
      const excluded = exclusiveWithOf(ruleset, groupSlug);
      const left = (ruleset.killers[killerSlug]?.groupSlugs ?? []).filter((slug) => excluded.includes(slug)).map(groupName);
      const names = { killer: killerName(killerSlug), group: groupName(groupSlug), left: left.join(t('common.listSeparator')) };
      const operations: DraftOperation[] = [{ op: 'killerGroups', args: { killerSlug, add: [groupSlug] } }];
      if (left.length === 0) return editing.apply(t('studio.edit.did.member.add', { killer: names.killer, group: names.group }), operations);
      const confirmed = await confirm({
        title: t('studio.edit.confirm.move.title', { killer: names.killer, group: names.group }),
        body: t('studio.edit.confirm.move.note', names),
        confirm: t('studio.edit.confirm.move.apply'),
      });
      return confirmed && editing.apply(t('studio.edit.did.member.move', names), operations);
    },
  };
}
