import React, { useId } from 'react';
import { compareNames, type LocalizedText } from '@rbd/catalog';
import type { ExceptionTarget, MutationScope, ReasonScope, RuleException } from '@rbd/core';
import { Languages, Square, SquareCheck, X } from 'lucide-react';
import { UI_LOCALES, useI18n } from '../../../i18n';
import { nativeLanguageName } from '../../../lib/changelog';
import { blockedGroups, ruleCardId, scopeId } from '../../../lib/projectPreview';
import { Button, inputClass, SELECTED_TAB } from '../../ui';
import { usePreview } from '../context';
import { selectClass } from '../parts';

export { ruleCardId, scopeId };

const LANGUAGES = UI_LOCALES.map(({ code }) => code);

export const chipToggleClass = (pressed: boolean): string =>
  `rounded-lg border px-2.5 py-1 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
    pressed ? SELECTED_TAB : 'border-slate-700 bg-[#0b0f19] text-slate-300 enabled:hover:border-slate-500'
  }`;

export function useScopeLabel(): (scope: ReasonScope) => string {
  const { t } = useI18n();
  const { killerName, groupName } = usePreview();
  return (scope) => {
    switch (scope.kind) {
      case 'general':
        return t('explorer.tab.general');
      case 'pool':
        return t('studio.edit.pool');
      case 'group':
        return groupName(scope.groupSlug);
      case 'killer':
        return killerName(scope.killerSlug);
    }
  };
}

/** Whom a rule in this file is for, to be said wherever it is edited. */
export function useReach(): (scope: MutationScope) => string {
  const { t } = useI18n();
  const { killerName, groupName } = usePreview();
  return (scope) =>
    scope.kind === 'general'
      ? t('studio.edit.reach.general')
      : scope.kind === 'group'
        ? t('studio.edit.reach.group', { name: groupName(scope.groupSlug) })
        : t('studio.edit.reach.killer', { name: killerName(scope.killerSlug) });
}

/** A button of nothing but an icon: large enough to hit, and larger for a finger. */
export const iconButtonClass =
  'inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md p-1 transition pointer-coarse:min-h-11 pointer-coarse:min-w-11';

export function RemoveButton({ label, onClick }: { label: string; onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`${iconButtonClass} text-slate-400 hover:bg-rose-950/60 hover:text-rose-200`}
    >
      <X className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
}

/** One of several things that can be on or off, with a mark that tells it from an ordinary button. */
export function ToggleChip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: React.ReactNode }): React.JSX.Element {
  const Icon = pressed ? SquareCheck : Square;
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} className={`inline-flex items-center gap-1.5 ${chipToggleClass(pressed)}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {children}
    </button>
  );
}

/** Chooses one killer or group. */
export function TargetSelect({
  label,
  killers,
  groups,
  onPick,
}: {
  label: string;
  killers: readonly string[];
  groups: readonly string[];
  onPick: (target: ExceptionTarget) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { killerName, groupName, gameLocale } = usePreview();
  const byName = [...killers].sort((a, b) => compareNames(killerName(a), killerName(b), gameLocale));
  return (
    <select
      aria-label={label}
      value=""
      onChange={(e) => {
        const [kind, slug] = e.target.value.split(':') as [string, string | undefined];
        if (slug) onPick(kind === 'group' ? { group: slug } : { killer: slug });
      }}
      className={`${selectClass} max-w-full py-1`}
    >
      <option value="">{label}</option>
      {groups.length > 0 && (
        <optgroup label={t('explorer.tab.groups')}>
          {groups.map((slug) => (
            <option key={slug} value={`group:${slug}`}>
              {groupName(slug)}
            </option>
          ))}
        </optgroup>
      )}
      {byName.length > 0 && (
        <optgroup label={t('studio.tab.killers')}>
          {byName.map((slug) => (
            <option key={slug} value={`killer:${slug}`}>
              {killerName(slug)}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

/** Whom a restriction of a General or group file can exempt, leaving out those it exempts already. */
export function ExemptSelect({
  scope,
  exceptions,
  label,
  onPick,
}: {
  scope: Exclude<MutationScope, { kind: 'killer' }>;
  exceptions: readonly RuleException[];
  label: string;
  onPick: (target: ExceptionTarget) => void;
}): React.JSX.Element {
  const { ruleset } = usePreview();
  const taken = new Set(exceptions.map(({ killer, group }) => killer ?? group));
  const inPool = Object.values(ruleset.killers).filter(({ status }) => status !== 'out_of_pool');
  const members = scope.kind === 'group' ? inPool.filter(({ groupSlugs }) => groupSlugs?.includes(scope.groupSlug)) : inPool;
  // A group cannot exempt itself, and one it excludes never has a killer in common with it.
  const excluded = scope.kind === 'group' ? blockedGroups(ruleset, [scope.groupSlug]).add(scope.groupSlug) : new Set<string>();
  return (
    <TargetSelect
      label={label}
      killers={members.map(({ killerSlug }) => killerSlug).filter((slug) => !taken.has(slug))}
      groups={ruleset.groups.map(({ slug }) => slug).filter((slug) => !excluded.has(slug) && !taken.has(slug))}
      onPick={onPick}
    />
  );
}

/** One recorded exception, with a way to withdraw it. */
export function ExceptionTag({ target, onRemove }: { target: string; onRemove: () => void }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <span className="inline-flex items-center gap-0.5 rounded-lg border border-emerald-500/40 bg-emerald-950/30 pl-2 text-xs text-emerald-200">
      {t('studio.edit.exceptFor', { target })}
      <RemoveButton label={t('studio.edit.removeException', { target })} onClick={onRemove} />
    </span>
  );
}

/** One text for everybody, or one per language. */
export function LocalizedTextField({
  label,
  value,
  onChange,
  maxLength,
  multiline = false,
}: {
  label: string;
  value: LocalizedText;
  onChange: (value: LocalizedText) => void;
  maxLength: number;
  multiline?: boolean;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const id = useId();
  const input = (key: string, text: string, change: (next: string) => void, language?: string) => {
    const props = {
      id: `${id}-${key}`,
      value: text,
      maxLength,
      lang: language,
      'aria-label': language ? `${label} (${nativeLanguageName(language)})` : label,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(e.target.value),
      className: inputClass,
    };
    return multiline ? <textarea rows={4} {...props} /> : <input type="text" {...props} />;
  };
  return (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="text-xs font-semibold text-slate-400">{label}</legend>
      {typeof value === 'string' ? (
        <>
          {input('all', value, onChange)}
          <Button icon={Languages} onClick={() => onChange({ [locale]: value })}>
            {t('studio.edit.perLanguage')}
          </Button>
        </>
      ) : (
        [...new Set([...Object.keys(value), ...LANGUAGES])].map((language) => (
          <div key={language} className="space-y-1">
            <span className="text-xs text-slate-400">{nativeLanguageName(language)}</span>
            {input(language, value[language] ?? '', (next) => onChange({ ...value, [language]: next }), language)}
          </div>
        ))
      )}
    </fieldset>
  );
}
