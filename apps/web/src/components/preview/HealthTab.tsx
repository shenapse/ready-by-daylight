import React, { useRef } from 'react';
import { classifyPath, type DiagnosticCode, type HealthEntry, type HealthItem, type HealthReport, type HealthSeverity } from '@rbd/core';
import { EyeOff, LocateFixed } from 'lucide-react';
import { useI18n } from '../../i18n';
import { healthTarget, isNotice, leadsNowhere, noticeKillerTarget } from '../../lib/projectPreview';
import { DiagnosticCodeLink } from '../Diagnostics';
import { MoreList } from '../MoreList';
import { FindingBody, FindingOutcome } from '../RuleSources';
import { Button, buttonClass, Notice, SEVERITY_STYLE } from '../ui';
import { usePreview } from './context';
import { ToggleChip } from './edit/fields';
import { KeptDetails, useKept } from './memory';
import { SourceError } from './OverviewTab';
import { categoryLabel, EntityChip, FoldedKillers, GroupChip, KillerChip } from './parts';

const SEVERITIES = ['error', 'warning', 'notice'] as const satisfies readonly HealthSeverity[];

type HealthCode = HealthEntry['code'];

const countItems = (entries: readonly HealthEntry[]): number => entries.reduce((sum, { items }) => sum + items.length, 0);
const toggled = <T,>(list: readonly T[], value: T): T[] => (list.includes(value) ? list.filter((other) => other !== value) : [...list, value]);

/** Every problem by its cause, with what it affects. */
export function HealthTab(): React.JSX.Element {
  const { t } = useI18n();
  const { health, sourceHealth, project } = usePreview();
  // Only what is listed: the counts, the badges and whether the rules can be published cover everything.
  const [hidden, setHidden] = useKept<readonly HealthSeverity[]>('health:hidden', []);
  const counts: Record<HealthSeverity, number> = { error: health.errors, warning: health.warnings, notice: health.notices };
  const [hiddenCodes, setHiddenCodes] = useKept<readonly HealthCode[]>('health:hiddenCodes', []);
  const ofSeverity = health.entries.filter(({ severity }) => !hidden.includes(severity));
  const shown = ofSeverity.filter(({ code }) => !hiddenCodes.includes(code));
  const hiddenCount = countItems(health.entries) - countItems(shown);
  // A kind can come in more than one severity; it is chosen as one.
  const codes = [...new Set(ofSeverity.map(({ code }) => code))];
  // Some buttons are gone once they were used: the keyboard goes on from the filter, not from the top of the page.
  const filter = useRef<HTMLDivElement>(null);
  const toFilter = () => filter.current?.focus({ preventScroll: true });
  const showAll = () => {
    setHidden([]);
    setHiddenCodes([]);
    toFilter();
  };
  const hideCodes = (more: readonly HealthCode[]) => {
    setHiddenCodes([...new Set([...hiddenCodes, ...more])]);
    toFilter();
  };
  return (
    <div className="space-y-4">
      {(sourceHealth || project.sourceErrorCode) && (
        <section aria-label={t('studio.health.sourceHeading')} className="space-y-3">
          <SourceError link={false} />
          {sourceHealth && <HealthEntries report={sourceHealth} locate={false} />}
          <h2 className="border-t border-slate-800 pt-4 text-sm font-bold text-slate-100">{t('studio.health.shownHeading')}</h2>
        </section>
      )}
      {health.entries.length === 0 ? (
        <Notice>{t('studio.health.clean')}</Notice>
      ) : (
        <>
          <div ref={filter} tabIndex={-1} className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
            <div role="group" aria-label={t('manage.show')} className="flex flex-wrap gap-1.5">
              {SEVERITIES.map((severity) => (
                <ToggleChip key={severity} pressed={!hidden.includes(severity)} onClick={() => setHidden(toggled(hidden, severity))}>
                  {`${t(`studio.severity.${severity}`)} (${counts[severity]})`}
                </ToggleChip>
              ))}
            </div>
            <p role="status" className="text-slate-400">
              {hiddenCount > 0 && t('studio.health.hidden', { count: hiddenCount })}
            </p>
            {hidden.length + hiddenCodes.length > 0 && <Button onClick={showAll}>{t('studio.health.showAll')}</Button>}
          </div>
          {codes.length > 0 && (
            <KeptDetails id="health:kinds" open className="text-xs">
              <summary className="cursor-pointer font-semibold text-slate-300 hover:text-slate-100">{t('studio.health.kinds')}</summary>
              <div role="group" aria-label={t('studio.health.kinds')} className="flex flex-wrap items-center gap-1.5 pt-2">
                {codes.map((code) => (
                  <ToggleChip key={code} pressed={!hiddenCodes.includes(code)} onClick={() => setHiddenCodes(toggled(hiddenCodes, code))}>
                    {`${t(`studio.code.${code}`)} (${countItems(ofSeverity.filter((entry) => entry.code === code))})`}
                  </ToggleChip>
                ))}
                {/* From here, a click or two leaves only the kinds that matter now. */}
                {codes.length > 1 && codes.some((code) => !hiddenCodes.includes(code)) && (
                  <Button onClick={() => hideCodes(codes)}>{t('studio.health.clearKinds')}</Button>
                )}
              </div>
            </KeptDetails>
          )}
          {shown.length === 0 && <Notice>{t('studio.health.allHidden')}</Notice>}
          <HealthEntries report={{ ...health, entries: shown }} onHide={(code) => hideCodes([code])} />
        </>
      )}
    </div>
  );
}

/** Without `locate`, the findings are about files that are not on display: they are named by file and line. */
function HealthEntries({ report, locate, onHide }: { report: HealthReport; locate?: boolean; onHide?: (code: HealthCode) => void }): React.JSX.Element {
  return (
    <div className="space-y-3">
      {report.entries.map((entry) => (
        <HealthCard key={`${entry.severity}-${entry.code}`} entry={entry} locate={locate} onHide={onHide} />
      ))}
    </div>
  );
}

/** Findings of one kind that stay in view, and entries of one finding. */
const ROWS = 6;
const ENTITIES = 8;

/** Names findings by what they are about, not by their line: a check after an edit then finds what was unfolded. */
function withIds(code: HealthEntry['code'], items: readonly HealthItem[]): { id: string; item: HealthItem }[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const about = [code, item.file, item.category, item.entities.length === 1 ? item.entities[0] : ''].join('|');
    const nth = seen.get(about) ?? 0;
    seen.set(about, nth + 1);
    return { id: `health:${about}|${nth}`, item };
  });
}

export function HealthCard({
  entry,
  killers = true,
  locate = true,
  onHide,
}: {
  entry: HealthEntry;
  killers?: boolean;
  locate?: boolean;
  /** Leaves findings of this kind out of the list. */
  onHide?: (code: HealthCode) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { severity, code, items } = entry;
  const { icon: Icon, text, border } = SEVERITY_STYLE[severity];
  return (
    <section className={`space-y-2 rounded-2xl border bg-[#111623] p-4 ${border}`}>
      <h3 className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-slate-100">
        <span className="flex items-center gap-2">
          <Icon className={`h-4 w-4 shrink-0 ${text}`} aria-label={t(`studio.severity.${severity}`)} />
          {t(`studio.code.${code}`)}
          {items.length > 1 && <span className={`text-xs ${text}`}>×{items.length}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {!isNotice(code) && <DiagnosticCodeLink code={code as DiagnosticCode} className="font-normal text-slate-300" />}
          {onHide && (
            <Button icon={EyeOff} aria-label={t('studio.health.hideKindNamed', { kind: t(`studio.code.${code}`) })} onClick={() => onHide(code)}>
              {t('studio.health.hideKind')}
            </Button>
          )}
        </span>
      </h3>
      <MoreList
        items={withIds(code, items)}
        limit={ROWS}
        keyOf={({ id }) => id}
        id={`health:${severity}:${code}:${locate}`}
        label={t(`studio.code.${code}`)}
        className="divide-y divide-slate-800/70"
        itemClassName="py-2.5 first:pt-0 last:pb-0"
      >
        {({ id, item }) => <HealthRow id={id} code={code} item={item} killers={killers} locate={locate} />}
      </MoreList>
    </section>
  );
}

/** What the health report says about one killer or group, folded: the summary tells how bad it is. `title` is the key of a text with a `count`. */
export function FoldedFindings({ id, title, entries, killers }: { id: string; title: string; entries: HealthEntry[]; killers?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const worst = SEVERITIES.find((severity) => entries.some((entry) => entry.severity === severity))!;
  const { icon: Icon, text } = SEVERITY_STYLE[worst];
  return (
    <KeptDetails id={id}>
      <summary className="cursor-pointer text-xs font-semibold text-slate-200">
        <Icon className={`mr-1.5 inline h-4 w-4 align-text-bottom ${text}`} aria-label={t(`studio.severity.${worst}`)} />
        {t(title, { count: countItems(entries) })}
      </summary>
      <div className="space-y-3 pt-3">
        {entries.map((entry) => (
          <HealthCard key={`${entry.severity}-${entry.code}`} entry={entry} killers={killers} />
        ))}
      </div>
    </KeptDetails>
  );
}

interface HealthRowProps {
  id: string;
  code: HealthEntry['code'];
  item: HealthItem;
  killers: boolean;
  locate: boolean;
}

function HealthRow({ id, code, item, killers, locate }: HealthRowProps): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, go, editing, gameLocale } = usePreview();
  const { category } = item;
  // A finding in the file of the only killer it concerns has that killer above.
  const namesKiller = locate && item.scope?.kind === 'killer' && item.killers.length === 1 && item.killers[0] === item.scope.slug;
  // A notice about several killers has no place of its own, but one for each of them.
  const openKiller = (slug: string) => {
    const target = noticeKillerTarget(code, category, slug, ruleset, editing !== null);
    if (target) go.open(target.search, target.card);
    else go.killer(slug);
  };
  return (
    <div className="space-y-1.5 text-xs text-slate-300">
      <FindingOutcome code={code} item={item} />
      {locate ? <Located id={id} code={code} item={item} /> : <FileLine id={id} item={item} />}
      <FindingBody code={code} item={item} locale={gameLocale} id={id} />
      {killers && item.killers.length > 0 && !namesKiller && (
        <div className="flex flex-wrap items-start gap-2">
          <span className="pt-1 text-slate-400">{t('studio.health.affected')}</span>
          <FoldedKillers id={`${id}:killers`} slugs={item.killers} onOpen={locate && isNotice(code) ? openKiller : undefined} />
        </div>
      )}
      {locate && item.file && placeKind(item) !== null && (
        <p className="wrap-anywhere text-slate-400">
          {t('studio.health.file')}
          <Position item={item} />
        </p>
      )}
    </div>
  );
}

const positionOf = ({ file, line, column }: HealthItem): string => [file, line, column].filter((part) => part !== undefined).join(':');

/** Where a finding is, as a link where the files can be seen. Lines of an older version than the files (`newest`) may have moved. */
function Position({ item, newest = false }: { item: HealthItem; newest?: boolean }): React.JSX.Element {
  const { openFile, sourceHealth } = usePreview();
  const { file, line } = item;
  const className = 'wrap-anywhere text-left font-mono text-xs';
  if (!openFile || file === undefined || (sourceHealth && !newest)) return <span className={`${className} text-slate-400`}>{positionOf(item)}</span>;
  return (
    <button type="button" onClick={() => openFile(file, line)} className={`${className} text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200`}>
      {positionOf(item)}
    </button>
  );
}

/** What a finding is about, to be named by its place; `null` when only its file can name it. */
function placeKind({ scope, file }: HealthItem): 'general' | 'group' | 'killer' | 'pool' | 'groups' | null {
  if (scope) return scope.kind;
  const kind = file === undefined ? undefined : classifyPath(file).kind;
  return kind === 'pool' || kind === 'manifest' ? 'pool' : kind === 'assignment' ? 'groups' : null;
}

function Entities({ id, item: { category, entities } }: { id: string; item: HealthItem }): React.JSX.Element | null {
  const { t } = useI18n();
  if (!category) return null;
  return (
    <>
      <span className="text-xs text-slate-400">{categoryLabel(t, category)}</span>
      {entities.length > 0 && (
        <MoreList items={entities} limit={ENTITIES} keyOf={(slug) => slug} id={`${id}:entities`} label={categoryLabel(t, category)}>
          {(slug) => <EntityChip category={category} slug={slug} />}
        </MoreList>
      )}
    </>
  );
}

/** Where a finding is in the files. */
function FileLine({ id, item }: { id: string; item: HealthItem }): React.JSX.Element | null {
  const { ruleset } = usePreview();
  const { file, scope, category } = item;
  const groupOfFile = scope?.kind === 'group' && ruleset.groups.some(({ slug }) => slug === scope.slug) ? scope.slug : undefined;
  if (!file && !category) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {file && <Position item={item} newest />}
      {groupOfFile && <GroupChip slug={groupOfFile} />}
      <Entities id={id} item={item} />
    </div>
  );
}

/** Where a finding is in the editor, with a way there. */
function Located({ id, code, item }: Pick<HealthRowProps, 'id' | 'code' | 'item'>): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, search, go, editing, killerName, groupName } = usePreview();
  const { scope, file, category, killers } = item;
  const kind = placeKind(item);
  const found = healthTarget(code, item, ruleset, editing !== null);
  const target = found && !leadsNowhere(search, found) ? found : null;
  if (!target && !kind && !file && !category) return null;
  const owner = scope && scope.kind !== 'general' ? scope : undefined;
  const place = owner ? (owner.kind === 'group' ? groupName(owner.slug) : killerName(owner.slug)) : kind ? t(`studio.place.${kind}`) : killers.length === 1 ? killerName(killers[0]!) : '';
  const where = [place, ...(category ? [categoryLabel(t, category)] : [])].filter(Boolean).join(' › ');
  const { tab, section } = target?.search ?? {};
  const label = t(`studio.health.open.${tab === 'pool' ? 'pool' : tab === 'killers' && section === undefined ? 'killer' : 'rule'}`);
  const name = t('studio.health.openNamed', { label, where });
  return (
    <div className="flex flex-wrap items-start gap-x-2 gap-y-1.5">
      <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-2">
        {owner?.kind === 'group' ? (
          <GroupChip slug={owner.slug} fixed />
        ) : owner?.kind === 'killer' ? (
          <KillerChip slug={owner.slug} fixed />
        ) : kind ? (
          <span className="font-semibold text-slate-200">{place}</span>
        ) : (
          file && <Position item={item} />
        )}
        <Entities id={id} item={item} />
      </div>
      {target && (
        <button
          type="button"
          aria-label={name}
          title={name}
          onClick={() => go.open(target.search, target.card)}
          className={`${buttonClass('info')} ml-auto shrink-0 pointer-coarse:min-h-9`}
        >
          <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </button>
      )}
    </div>
  );
}
