import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { Building2, Check, ChevronDown } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';
import { useBackCloses } from '../lib/dialogHistory';
import type { RecentEventEntry, RecentRulesetEntry } from '../lib/recentRulesets';
import { countRulesetsByStatus, filterPublicRulesets, parseRulesetParam } from '../lib/rulesetFilter';
import type { PublicRulesetListItem, RulesetEffectiveStatus } from '../lib/types';
import { SearchInput } from './SearchInput';
import { SELECTED_SEGMENT } from './ui';

export interface RulesetPickerOption {
  value: string;
  label: string;
  /** Why it cannot be chosen. */
  disabledReason?: string;
}

export const publicRulesetValue = (orgSlug: string, rulesetSlug: string): string =>
  `public:${orgSlug}/${rulesetSlug}`;
/** The ruleset behind a value of {@link publicRulesetValue}. */
export const rulesetOfValue = (value: string): { orgSlug: string; rulesetSlug: string } | null =>
  value.startsWith('public:') ? parseRulesetParam(value.slice('public:'.length)) : null;
export const eventRulesetValue = (eventId: string): string => `event:${eventId}`;

export interface RulesetPickerProps {
  /** The choice in force, as one of the values below. */
  value: string;
  /** Its name: it may be a ruleset that no list has, such as one opened from a link. */
  label: string;
  /** Choices that are no published ruleset, before and after the lists. */
  leading?: readonly RulesetPickerOption[];
  leadingHeading?: string;
  /** Why a listed ruleset cannot be chosen here, if so. */
  disabledReasonOf?: (ruleset: PublicRulesetListItem) => string | undefined;
  trailing?: readonly RulesetPickerOption[];
  recentRulesets: readonly RecentRulesetEntry[];
  recentEvents: readonly RecentEventEntry[];
  onChange: (value: string) => void;
  id?: string;
  disabled?: boolean;
  /** Why it is disabled. */
  hint?: string;
}

/**
 * Chooses the ruleset, on every page that reads one. Must sit in a `ContextBar`, which the list
 * opens under. The filters are inside, so that they take no room while no one is choosing.
 */
export function RulesetPicker({
  value,
  label,
  leading = [],
  leadingHeading,
  disabledReasonOf,
  trailing = [],
  recentRulesets,
  recentEvents,
  onChange,
  id,
  disabled = false,
  hint,
}: RulesetPickerProps): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, publicRulesets, publicOrgs } = useApp();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<RulesetEffectiveStatus>('active');
  const [org, setOrg] = useState('');
  const [query, setQuery] = useState('');
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A dialog around the picker stays open.
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useBackCloses(open, () => {
    setOpen(false);
    buttonRef.current?.focus();
  });

  const counts = useMemo(() => countRulesetsByStatus(publicRulesets, org), [publicRulesets, org]);
  const listed = useMemo(
    () => filterPublicRulesets(publicRulesets, { status, orgSlug: org, query, locale: gameLocale }),
    [publicRulesets, status, org, query, gameLocale],
  );
  const matches = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());

  const groups: { key: string; heading?: string; options: RulesetPickerOption[] }[] = useMemo(() => {
    const listedValues = new Set(listed.map((rs) => publicRulesetValue(rs.org.slug, rs.slug)));
    const leadingValues = new Set(leading.map((option) => option.value));
    return [
      { key: 'leading', heading: leadingHeading, options: leading.filter((option) => matches(option.label)) },
      {
        key: 'listed',
        heading: t(status === 'active' ? 'explorer.filter.groupActive' : 'explorer.filter.groupArchived'),
        options: listed
          .map((rs) => ({
            value: publicRulesetValue(rs.org.slug, rs.slug),
            label: `${rs.org.name} — ${resolveLocalizedText(rs.name, gameLocale) || rs.slug} (${rs.latestVersionTag})`,
            disabledReason: disabledReasonOf?.(rs),
          }))
          .filter((option) => !leadingValues.has(option.value)),
      },
      {
        key: 'recent',
        heading: t('explorer.filter.groupRecent'),
        // Unlisted ones, and those the filters above leave out.
        options: recentRulesets
          .map((entry) => ({
            value: publicRulesetValue(entry.orgSlug, entry.rulesetSlug),
            label: `${entry.orgName} — ${resolveLocalizedText(entry.rulesetName, gameLocale) || entry.rulesetSlug} (${entry.versionTag})`,
          }))
          .filter((option) => !listedValues.has(option.value) && matches(option.label)),
      },
      {
        key: 'events',
        heading: t('events.recentGroup'),
        options: recentEvents
          .map((entry) => ({
            value: eventRulesetValue(entry.eventId),
            label: `${t('events.temporaryPrefix')} ${resolveLocalizedText(entry.name, gameLocale) || entry.eventId}`,
          }))
          .filter((option) => matches(option.label)),
      },
      { key: 'trailing', options: trailing.filter((option) => matches(option.label)) },
    ].filter((group) => group.options.length > 0);
  }, [leading, leadingHeading, disabledReasonOf, trailing, listed, recentRulesets, recentEvents, status, query, gameLocale, t]);

  const choose = (next: string) => {
    setOpen(false);
    setQuery('');
    buttonRef.current?.focus();
    if (next !== value) onChange(next);
  };

  return (
    <>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${t('explorer.selectRuleset')}: ${label}`}
        title={disabled && hint ? hint : label}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className={`flex min-w-0 flex-1 items-center gap-2 rounded-xl border bg-[#0b0f19] px-3 py-2 text-left text-sm font-semibold text-slate-100 transition hover:border-slate-500 focus:border-sky-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-slate-700/90 ${
          open ? 'border-sky-500' : 'border-slate-700/90'
        }`}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={t('explorer.selectRuleset')}
          className="absolute left-0 right-0 top-full z-10 mt-1.5 flex max-h-[min(32rem,70dvh)] flex-col rounded-2xl border border-slate-700 bg-[#0f1420] shadow-2xl shadow-black/80 sm:right-auto sm:w-[38rem] sm:max-w-full"
        >
          {publicRulesets.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 p-2.5">
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder={t('explorer.filter.searchPlaceholder')}
                className="grow basis-52"
              />
              <div
                className="inline-flex rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5 text-xs"
                role="group"
                aria-label={t('explorer.filter.statusLabel')}
              >
                {(['active', 'archived'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={status === option}
                    onClick={() => setStatus(option)}
                    className={`rounded-md px-2 py-1 font-semibold transition ${
                      status === option ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t(`explorer.filter.${option}`, { count: counts[option] })}
                  </button>
                ))}
              </div>
              {publicOrgs.length > 1 && (
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0b0f19] px-2 py-1 text-xs text-slate-300">
                  <Building2 className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  <select
                    aria-label={t('explorer.filter.orgLabel')}
                    value={org}
                    onChange={(e) => setOrg(e.target.value)}
                    className="max-w-40 bg-transparent text-xs font-medium text-slate-200 focus:outline-none"
                  >
                    <option value="" className="bg-[#0b0f19]">
                      {t('explorer.filter.allOrgs')}
                    </option>
                    {publicOrgs.map((entry) => (
                      <option key={entry.slug} value={entry.slug} className="bg-[#0b0f19]">
                        {entry.name} ({status === 'active' ? entry.activeCount : entry.archivedCount})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          <div className="min-h-0 space-y-2 overflow-y-auto p-2">
            {groups.length === 0 && (
              <p role="status" className="px-2 py-4 text-center text-sm text-slate-400">
                {t('common.noMatches', { query: query.trim() })}
              </p>
            )}
            {groups.map((group) => (
              <div key={group.key} role="group" aria-label={group.heading}>
                {group.heading && (
                  <h3 className="px-2 pb-1 pt-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">
                    {group.heading}
                  </h3>
                )}
                <ul>
                  {group.options.map((option) => {
                    const selected = option.value === value;
                    return (
                      <li key={option.value}>
                        <button
                          type="button"
                          aria-current={selected || undefined}
                          // Still focusable, so that everybody can read the reason.
                          aria-disabled={option.disabledReason !== undefined || undefined}
                          onClick={() => {
                            if (option.disabledReason === undefined) choose(option.value);
                          }}
                          className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition ${
                            option.disabledReason !== undefined
                              ? 'cursor-not-allowed text-slate-400'
                              : `hover:bg-slate-800/70 ${selected ? 'bg-sky-600/20 font-semibold text-sky-50' : 'text-slate-200'}`
                          }`}
                        >
                          <span className="wrap-anywhere min-w-0 flex-1">
                            {option.label}
                            {option.disabledReason !== undefined && (
                              <span className="block text-xs font-normal text-slate-400">{option.disabledReason}</span>
                            )}
                          </span>
                          {selected && <Check className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
