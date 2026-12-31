import React from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { COMBO_CATEGORIES, type RuledCategory } from '@rbd/core';
import { ArrowRight, LocateFixed, Undo2 } from 'lucide-react';
import { useI18n } from '../../../i18n';
import type { ChangeSubject, ChangeValue, DraftChange } from '../../../lib/draftChanges';
import { changeTarget } from '../../../lib/projectPreview';
import { useAllowanceLabel } from '../../allowances';
import { Dialog } from '../../Dialog';
import { Button, buttonClass, Notice } from '../../ui';
import { usePreview } from '../context';
import { categoryLabel, comboLabel, useLimitLabel, useTargetLabel } from '../parts';
import { pooledRuleCategory } from '../../../lib/ruleCategories';
import { useScopeLabel } from './fields';

/** Longer lists of changes are folded where they stand next to other things. */
const OPEN = 6;

interface ChangeText {
  /** The file, as people call it. */
  where: string;
  what: string;
  before: string;
  after: string;
}

/** Puts one change into words. */
export function useChangeText(): (change: DraftChange) => ChangeText {
  const { t } = useI18n();
  const { nameOf, killerName, groupName, gameLocale } = usePreview();
  const scopeLabel = useScopeLabel();
  const limitLabel = useLimitLabel();
  const targetLabel = useTargetLabel();
  const allowanceLabel = useAllowanceLabel();
  const join = (names: readonly string[]) => names.join(t('common.listSeparator')) || t('common.none');
  const chapterName = (slug: string) => {
    const { chapters } = getCatalog();
    return Object.hasOwn(chapters, slug) ? resolveEntityName(chapters[slug]!, gameLocale) : slug;
  };
  const nameIn = (category: RuledCategory | undefined, slug: string) => (category ? nameOf(category, slug) : killerName(slug));
  const what = (subject: ChangeSubject): string => {
    switch (subject.kind) {
      case 'chapter':
        return chapterName(subject.slug);
      case 'poolEntry':
        return nameIn(pooledRuleCategory(subject.category, subject.slug), subject.slug);
      case 'entry':
        return nameOf(subject.category, subject.slug);
      case 'list':
        return t('studio.edit.subject.list', { category: categoryLabel(t, subject.category) });
      case 'rarity':
        return t('studio.rule.rarity', { category: categoryLabel(t, subject.category), rarity: t(`studio.rarity.${subject.rarity}`) });
      case 'allowedRarity':
        return `${categoryLabel(t, subject.category)} — ${allowanceLabel(subject.allowance)}`;
      case 'require':
        return t('studio.rule.require', {
          category: categoryLabel(t, subject.category),
          names: subject.slugs.map((slug) => nameOf(subject.category, slug)).join(' / '),
        });
      case 'combo':
        return t('studio.rule.combo', {
          kind: comboLabel(t, subject.combo),
          names: subject.perks.map((perk) => nameOf(COMBO_CATEGORIES[subject.combo], perk)).join(' + '),
        });
      case 'limit':
        return limitLabel(subject.limit.limit, subject.limit.key);
      default:
        return t(`studio.edit.subject.${subject.kind}`);
    }
  };
  const value = (subject: ChangeSubject, shown: ChangeValue): string => {
    switch (shown.is) {
      case 'state': {
        const state = t(`studio.edit.value.${shown.state}`);
        const said = shown.reason === undefined ? state : t('studio.edit.value.reason', { state, reason: shown.reason });
        if (!shown.except) return said;
        const targets = shown.except.map((exception) =>
          exception.slug !== undefined && subject.kind === 'rarity' ? `${nameOf(subject.category, exception.slug)} (${targetLabel(exception)})` : targetLabel(exception),
        );
        return t('studio.edit.value.except', { state: said, targets: join(targets) });
      }
      case 'require': {
        const survivorReq = subject.kind === 'require' && subject.category.startsWith('survivor_');
        const state =
          shown.count === null
            ? t('review.requirementNone')
            : t(survivorReq ? 'review.requirementSurvivors' : 'review.requirementSlots', { count: shown.count });
        const said = shown.reason === undefined ? state : t('studio.edit.value.reason', { state, reason: shown.reason });
        if (!shown.except) return said;
        return t('studio.edit.value.except', { state: said, targets: join(shown.except.map(targetLabel)) });
      }
      case 'text': {
        const text = resolveLocalizedText(shown.text, gameLocale);
        return !text ? t('common.none') : subject.kind === 'untilChapter' ? chapterName(text) : text;
      }
      case 'number': {
        const base = shown.value === undefined ? t('studio.edit.limit.unset') : String(shown.value);
        const said = shown.reason === undefined ? base : t('studio.edit.value.reason', { state: base, reason: shown.reason });
        if (!shown.except) return said;
        const targets = shown.except.map((ex) => t('studio.edit.limit.exceptionTag', { target: targetLabel(ex), limit: ex.limit }));
        return t('studio.edit.value.except', { state: said, targets: join(targets) });
      }
      case 'groups':
        return join(shown.slugs.map(groupName));
      case 'list':
        return shown.list === null ? t('studio.edit.list.mode.none') : t('studio.edit.value.list', { mode: t(`studio.edit.list.mode.${shown.list}`), count: shown.count });
    }
  };
  return ({ scope, subject, before, after }) => ({
    where: scope.kind === 'project' ? t('studio.edit.subject.project') : scopeLabel(scope),
    what: what(subject),
    before: value(subject, before),
    after: value(subject, after),
  });
}

interface ChangeLinks {
  /** Each change leads to where it is edited. Not where the list stands there itself. */
  links?: boolean;
  /** Before a link is followed, such as to close the dialog with the list. */
  onLeave?: () => void;
}

function ChangeRow({ change, showScope, links = false, onLeave }: { change: DraftChange; showScope: boolean } & ChangeLinks): React.JSX.Element {
  const { t } = useI18n();
  const { editing, ruleset, go } = usePreview();
  const { where, what, before, after } = useChangeText()(change);
  const name = `${where}: ${what}`;
  const target = links && editing ? changeTarget(change, ruleset) : null;
  const openLabel = t('studio.edit.openNamed', { name });
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-xs">
      <span className="min-w-0 flex-1 basis-56">
        {showScope && <span className="text-slate-400">{where}: </span>}
        <span className="font-semibold text-slate-100">{what}:</span>{' '}
        <span className="wrap-anywhere text-slate-300">
          <span className="text-slate-400">{before}</span>
          <ArrowRight className="mx-1 inline h-3 w-3 text-amber-300" aria-label={t('studio.edit.value.becomes')} />
          <span className="font-semibold text-amber-100">{after}</span>
        </span>
      </span>
      {editing && (
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {target && (
            <button
              type="button"
              aria-label={openLabel}
              title={openLabel}
              onClick={() => {
                onLeave?.();
                go.open(target.search, target.card);
              }}
              className={`${buttonClass('info')} pointer-coarse:min-h-9`}
            >
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
              {t('studio.edit.open')}
            </button>
          )}
          <button
            type="button"
            aria-label={`${t('studio.edit.takeBack')}: ${name}`}
            onClick={() => void editing.takeBack(change.id)}
            className={`${buttonClass()} pointer-coarse:min-h-9`}
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t('studio.edit.takeBack')}
          </button>
        </span>
      )}
    </li>
  );
}

export function ChangeList({ changes, showScope = true, links, onLeave }: { changes: readonly DraftChange[]; showScope?: boolean } & ChangeLinks): React.JSX.Element {
  return (
    <ul className="divide-y divide-slate-800/70">
      {changes.map((change) => (
        <ChangeRow key={change.id} change={change} showScope={showScope} links={links} onLeave={onLeave} />
      ))}
    </ul>
  );
}

/** Marks, next to the rules it concerns, what has not been saved yet, with a way to take it back. */
export function Unsaved({ match, showScope = false }: { match: (change: DraftChange) => boolean; showScope?: boolean }): React.JSX.Element | null {
  const { t } = useI18n();
  const { editing, trial } = usePreview();
  const changes = editing?.changes.filter(match) ?? [];
  if (changes.length === 0) return null;
  const label = t(trial ? 'studio.edit.changedHere' : 'studio.edit.unsavedHere', { count: changes.length });
  return (
    <div className="rounded-r-lg border-l-2 border-amber-400 bg-amber-950/20 px-3 py-1.5">
      {changes.length > OPEN ? (
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-amber-200">{label}</summary>
          <ChangeList changes={changes} showScope={showScope} />
        </details>
      ) : (
        <>
          <p className="text-xs font-semibold text-amber-200">{label}</p>
          <ChangeList changes={changes} showScope={showScope} />
        </>
      )}
    </div>
  );
}

/** Everything the draft changes; also the last look before it is saved. */
export function ChangesDialog({
  changes,
  omitted = [],
  errors = 0,
  onClose,
  onSave,
}: {
  changes: readonly DraftChange[];
  /** Input of forms that is not in the draft. */
  omitted?: readonly string[];
  errors?: number;
  onClose: () => void;
  /** Present when the draft can be saved from here. */
  onSave?: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { go } = usePreview();
  return (
    <Dialog
      wide
      title={t(onSave ? 'studio.edit.review.title' : 'studio.edit.review.list', { count: changes.length })}
      onClose={onClose}
      footer={
        <>
          <Button
            onClick={() => {
              onClose();
              go.tab('changes');
            }}
          >
            {t('studio.edit.review.effects')}
          </Button>
          <span className="flex-1" />
          <Button onClick={onClose}>{t(onSave ? 'studio.edit.review.back' : 'common.close')}</Button>
          {onSave && (
            <Button
              tone="primary"
              onClick={() => {
                onClose();
                onSave();
              }}
            >
              {t('studio.edit.save')}
            </Button>
          )}
        </>
      }
    >
      {errors > 0 && <Notice tone="error">{t('studio.edit.review.errors', { count: errors })}</Notice>}
      {omitted.length > 0 && (
        <Notice tone="warning" title={t('studio.edit.pending.title')}>
          <p>{t('studio.edit.pending.omissionNote')}</p>
          <ul className="list-disc pl-4">
            {omitted.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        </Notice>
      )}
      {changes.length === 0 ? <p className="text-xs">{t('studio.edit.review.other')}</p> : <ChangeList changes={changes} links onLeave={onClose} />}
      {onSave && <p className="text-xs text-slate-400">{t('studio.edit.hint')}</p>}
    </Dialog>
  );
}
