import React, { useId, useState } from 'react';
import { compareNames, type LocalizedText } from '@rbd/catalog';
import { entitiesOf, type ExceptionTarget, type MutationScope, type RuledCategory, type RuleException } from '@rbd/core';
import { Languages, X } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { nativeLanguageName } from '../../../lib/changelog';
import { sortKillerSlugs } from '../../../lib/entityOrder';
import { createSlugFilter } from '../../../lib/entitySearch';
import { blockedGroups } from '../../../lib/projectPreview';
import { EntityIcon } from '../../EntityIcon';
import { SearchInput } from '../../SearchInput';
import { Button, inputClass, SELECTED_TAB } from '../../ui';
import { usePreview } from '../context';
import { EntityChip, entityCategoryOf, selectClass } from '../parts';

/** More matches than this ask for a longer search. */
const SHOWN = 24;
const LANGUAGES = ['en', 'ja'];

export const chipToggleClass = (pressed: boolean): string =>
  `rounded-lg border px-2.5 py-1 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
    pressed ? SELECTED_TAB : 'border-slate-700 bg-[#0b0f19] text-slate-300 enabled:hover:border-slate-500'
  }`;

export function useScopeLabel(): (scope: MutationScope) => string {
  const { t } = useI18n();
  const { killerName, groupName } = usePreview();
  return (scope) =>
    scope.kind === 'general' ? t('explorer.tab.general') : scope.kind === 'group' ? groupName(scope.groupSlug) : killerName(scope.killerSlug);
}

export function RemoveButton({ label, onClick }: { label: string; onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="rounded-md p-1 text-slate-400 transition hover:bg-rose-950/60 hover:text-rose-200"
    >
      <X className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
}

/** Finds an entity by name. Results appear only while something is typed. */
export function EntityPicker({
  category,
  killerSlug,
  onPick,
  exclude = [],
}: {
  category: RuledCategory | 'killers';
  /** Limits power add-ons to one killer. */
  killerSlug?: string;
  onPick: (slug: string) => void;
  exclude?: readonly string[];
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { editing, killerName, gameLocale } = usePreview();
  const [query, setQuery] = useState('');
  if (!editing) return null;
  const kind = category === 'killers' ? 'killer' : category === 'maps' ? 'map' : category;
  const slugs = entitiesOf(editing.catalog, kind, { killerSlug })
    .map(({ slug }) => slug)
    .filter((slug) => !exclude.includes(slug));
  const matches = createSlugFilter(query, category === 'killers' ? 'killer' : entityCategoryOf(category), slugs, gameLocale);
  const matching = matches ? slugs.filter(matches) : [];
  const found = category === 'killers' ? sortKillerSlugs(matching, gameLocale) : matching;
  const pick = (slug: string) => {
    onPick(slug);
    setQuery('');
  };
  return (
    <div className="min-w-0 flex-1 basis-56 space-y-2">
      <SearchInput value={query} onChange={setQuery} className="sm:max-w-sm" />
      {matches && found.length === 0 && (
        <p role="status" className="text-xs text-slate-400">
          {t('common.noMatches', { query: query.trim() })}
        </p>
      )}
      {found.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {found.slice(0, SHOWN).map((slug) =>
            category === 'killers' ? (
              <button key={slug} type="button" onClick={() => pick(slug)} className={`inline-flex items-center gap-1.5 ${chipToggleClass(false)}`}>
                <EntityIcon category="killer" slug={slug} label={killerName(slug)} alt="" className="h-6 w-6" />
                {killerName(slug)}
              </button>
            ) : (
              <EntityChip key={slug} category={category} slug={slug} onClick={() => pick(slug)} />
            ),
          )}
          {found.length > SHOWN && <span className="self-center text-xs text-slate-400">{t('studio.edit.moreMatches', { count: found.length - SHOWN })}</span>}
        </div>
      )}
    </div>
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
