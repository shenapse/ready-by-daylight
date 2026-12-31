import React from 'react';
import type { HealthEntry, HealthItem } from '@rbd/core';
import { useI18n } from '../i18n';
import { summarizeFinding } from '../lib/findings';
import { groupRuleSources, type RuleSource, ruleName } from '../lib/ruleSources';
import { entityTagName } from './EntityTag';
import { MoreList } from './MoreList';

const FILES = 4;
const RULES = 4;

function useRuleSourceLabel(locale: string): (path: string) => React.ReactNode {
  const { t } = useI18n();
  return (path) => {
    const name = ruleName(path);
    switch (name.kind) {
      case 'list':
        return t(`finding.rule.${name.list}`, { category: t(`explorer.category.${name.category}`) });
      case 'combo':
        return t(`review.comboKind.${name.combo}`);
      case 'limit':
        return t(`review.limit.${name.limit}`, {
          name: name.perk ? entityTagName('survivor_perks', name.perk, locale) : name.itemType ? t(`explorer.itemType.${name.itemType}`) : '',
        });
      case 'path':
        return <span className="wrap-anywhere font-mono">{name.path}</span>;
    }
  };
}

/** Rules by what they are, each with the files that have it. `id`: see `MoreList`. */
export function RuleSources({ sources, locale, id }: { sources: readonly string[]; locale: string; id?: string }): React.JSX.Element {
  const labelOf = useRuleSourceLabel(locale);
  const { t } = useI18n();
  return (
    <MoreList<RuleSource>
      items={groupRuleSources(sources)}
      limit={RULES}
      keyOf={({ rule }) => rule}
      id={id && `${id}:rules`}
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5"
    >
      {({ rule, files }) => (
        <span className="flex flex-wrap items-center gap-1.5">
          {rule && <span className="font-medium text-slate-200">{labelOf(rule)}</span>}
          {files.length > 0 && (
            <MoreList items={files} limit={FILES} keyOf={(file) => file} id={id && `${id}:${rule}`} label={t('finding.files')} className="flex flex-wrap items-center gap-1">
              {(file) => <code className="wrap-anywhere rounded bg-slate-800/80 px-1.5 py-0.5 text-xs text-slate-300">{file}</code>}
            </MoreList>
          )}
        </span>
      )}
    </MoreList>
  );
}

/** What a finding comes to, in a line. It goes before the entries, whose list may be long. */
export function FindingOutcome({ code, item }: { code: HealthEntry['code']; item: Pick<HealthItem, 'message' | 'category' | 'entities' | 'blockedBy'> }): React.JSX.Element | null {
  const { t } = useI18n();
  const { outcome } = summarizeFinding(code, item);
  if (!outcome) return null;
  return <p className="font-semibold text-slate-100">{t(outcome.key, { count: outcome.count ?? 0, category: item.category ? t(`explorer.category.${item.category}`) : '' })}</p>;
}

/** The compiler's message, where nothing else describes a finding, and the rules behind it. */
export function FindingBody({
  code,
  item,
  locale,
  id,
}: {
  code: HealthEntry['code'];
  item: Pick<HealthItem, 'message' | 'suggestions' | 'category' | 'entities' | 'blockedBy'>;
  locale: string;
  id?: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const { message, sources } = summarizeFinding(code, item);
  return (
    <>
      {message && <p className="wrap-anywhere leading-relaxed">{message}</p>}
      {item.suggestions && item.suggestions.length > 0 && <p className="font-mono text-xs opacity-75">→ {item.suggestions.join(' / ')}</p>}
      {sources.length > 0 && (
        <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
          <span className="py-0.5 text-slate-400">{t('studio.health.blockedBy')}</span>
          <div className="min-w-0 flex-1 basis-56">
            <RuleSources sources={sources} locale={locale} id={id} />
          </div>
        </div>
      )}
    </>
  );
}
