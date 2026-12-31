import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';
import { useBackCloses } from '../lib/dialogHistory';
import { isTouchDevice } from '../lib/onScreenKeyboard';
import type { RecentEventEntry, RecentRulesetEntry } from '../lib/recentRulesets';
import {
  countRulesetsByStatus,
  filterPublicRulesets,
  getEffectiveStatus,
  orderPublicOrgs,
  parseRulesetParam,
} from '../lib/rulesetFilter';
import type { PublicOrgFilterItem, PublicRulesetListItem, RulesetEffectiveStatus } from '../lib/types';
import { SearchInput } from './SearchInput';
import { SELECTED_SEGMENT } from './ui';

export interface RulesetPickerOption {
  value: string;
  label: string;
  /** Why it cannot be chosen. */
  disabledReason?: string;
}

const PUBLIC_PREFIX = 'public:';
export const publicRulesetValue = (orgSlug: string, rulesetSlug: string): string =>
  `${PUBLIC_PREFIX}${orgSlug}/${rulesetSlug}`;
/** The ruleset behind a value of {@link publicRulesetValue}. */
export const rulesetOfValue = (value: string): { orgSlug: string; rulesetSlug: string } | null =>
  value.startsWith(PUBLIC_PREFIX) ? parseRulesetParam(value.slice(PUBLIC_PREFIX.length)) : null;
export const eventRulesetValue = (eventId: string): string => `event:${eventId}`;

/** How many recent choices show at first, so that they don't push what follows out of view. */
const RECENT_SHOWN = 4;

export interface RulesetPickerProps {
  /** The choice in force, as one of the values above. */
  value: string;
  /** Its name: it may be a ruleset that no list has, such as one opened from a link. */
  label: string;
  /** Choices to offer above the organizations. They can be chosen even if `disabledReasonOf` refuses them. */
  leading?: readonly RulesetPickerOption[];
  leadingHeading?: string;
  /** Why a listed ruleset cannot be chosen here, if so. */
  disabledReasonOf?: (ruleset: PublicRulesetListItem) => string | undefined;
  /** Choices that are no published ruleset. */
  others?: readonly RulesetPickerOption[];
  recentRulesets: readonly RecentRulesetEntry[];
  recentEvents: readonly RecentEventEntry[];
  onChange: (value: string) => void;
  id?: string;
  disabled?: boolean;
  /** Why it is disabled. */
  hint?: string;
}

interface Row extends RulesetPickerOption {
  /** Second line. */
  detail?: string;
  isArchived?: boolean;
}

/**
 * Chooses the ruleset, on every page that reads one: first the organization, then one of its rulesets.
 * Must sit in a `ContextBar`, which the list opens under. It always opens on the organizations, because
 * the ruleset in force may be one that the page picked by itself. A search looks through everything.
 */
export function RulesetPicker({
  value,
  label,
  leading = [],
  leadingHeading,
  disabledReasonOf,
  others = [],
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
  const [enteredSlug, setEnteredSlug] = useState<string | null>(null);
  const [chosenStatus, setChosenStatus] = useState<RulesetEffectiveStatus | null>(null);
  const [query, setQuery] = useState('');
  const [showsAllRecent, setShowsAllRecent] = useState(false);
  /** What takes the focus after a change of level, whose button is gone. An object, so that each change counts. */
  const [focusTarget, setFocusTarget] = useState<{ orgSlug: string | null } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const orgRefs = useRef(new Map<string, HTMLButtonElement>());
  const panelId = useId();

  const orgs = useMemo(() => orderPublicOrgs(publicOrgs), [publicOrgs]);
  const enteredOrg = orgs.find((entry) => entry.slug === enteredSlug) ?? null;
  // With a single organization there is nothing to choose first.
  const shownOrg = enteredOrg ?? (orgs.length === 1 ? orgs[0]! : null);

  const current = rulesetOfValue(value);
  const currentListed = current
    ? publicRulesets.find((rs) => rs.org.slug === current.orgSlug && rs.slug === current.rulesetSlug)
    : undefined;

  const openPanel = () => {
    setEnteredSlug(null);
    setChosenStatus(null);
    setQuery('');
    setShowsAllRecent(false);
    setFocusTarget(null);
    setOpen(true);
  };
  const enterOrg = (slug: string) => {
    setEnteredSlug(slug);
    setChosenStatus(null);
    setQuery('');
    setFocusTarget({ orgSlug: null });
  };
  const leaveOrg = () => {
    setFocusTarget({ orgSlug: enteredSlug });
    setEnteredSlug(null);
    setChosenStatus(null);
    setQuery('');
  };

  useEffect(() => {
    if (!open) return;
    // On touch devices, focusing the search would open the keyboard over the organizations.
    const field = isTouchDevice() ? null : panelRef.current?.querySelector<HTMLInputElement>('input');
    (field ?? panelRef.current)?.focus({ preventScroll: true });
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

  useEffect(() => {
    if (!focusTarget) return;
    const target = focusTarget.orgSlug === null ? backRef.current : orgRefs.current.get(focusTarget.orgSlug);
    (target ?? panelRef.current)?.focus();
  }, [focusTarget]);

  useBackCloses(open, () => {
    setOpen(false);
    buttonRef.current?.focus();
  });
  // Above the one for the panel: Back returns to the organizations first.
  useBackCloses(open && enteredOrg !== null, leaveOrg);

  const isSearching = query.trim() !== '';
  const matches = (...texts: (string | undefined)[]) =>
    texts.some((text) => text?.toLowerCase().includes(query.trim().toLowerCase()));

  const leadingValues = new Set(leading.map((option) => option.value));
  const rulesetRow = (rs: PublicRulesetListItem, withOrg: boolean): Row => ({
    value: publicRulesetValue(rs.org.slug, rs.slug),
    disabledReason: leadingValues.has(publicRulesetValue(rs.org.slug, rs.slug)) ? undefined : disabledReasonOf?.(rs),
    label: resolveLocalizedText(rs.name, gameLocale) || rs.slug,
    detail: withOrg ? `${rs.org.name} · ${rs.latestVersionTag}` : rs.latestVersionTag,
    isArchived: withOrg && getEffectiveStatus(rs) === 'archived',
  });

  const recentRows: Row[] = [
    ...recentRulesets.map((entry) => ({
      visitedAt: entry.visitedAt,
      row: {
        value: publicRulesetValue(entry.orgSlug, entry.rulesetSlug),
        label: resolveLocalizedText(entry.rulesetName, gameLocale) || entry.rulesetSlug,
        detail: `${entry.orgName} · ${entry.versionTag}`,
      },
    })),
    ...recentEvents.map((entry) => ({
      visitedAt: entry.visitedAt,
      row: {
        value: eventRulesetValue(entry.eventId),
        label: resolveLocalizedText(entry.name, gameLocale) || entry.eventId,
        detail: t('events.sheetOwner'),
      },
    })),
  ]
    .sort((a, b) => b.visitedAt - a.visitedAt)
    .map(({ row }) => row);

  const choose = (next: string) => {
    setOpen(false);
    buttonRef.current?.focus();
    if (next !== value) onChange(next);
  };

  const renderRows = (rows: readonly Row[], heading?: string, footer?: React.ReactNode) =>
    rows.length > 0 && (
      <Group heading={heading}>
        <ul>
          {rows.map((row) => {
            const selected = row.value === value;
            const isDisabled = row.disabledReason !== undefined;
            return (
              <li key={row.value}>
                <button
                  type="button"
                  aria-current={selected || undefined}
                  // Still focusable, so that everybody can read the reason.
                  aria-disabled={isDisabled || undefined}
                  onClick={() => {
                    if (!isDisabled) choose(row.value);
                  }}
                  className={rowClass(selected, isDisabled)}
                >
                  <RowText label={row.label} detail={row.detail} note={row.disabledReason} />
                  {row.isArchived && (
                    <span className="shrink-0 rounded-md border border-slate-700 px-1.5 py-0.5 text-xs text-slate-400">
                      {t('explorer.status.archived')}
                    </span>
                  )}
                  {selected && <Check className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ul>
        {footer}
      </Group>
    );

  const renderOrgs = (listed: readonly PublicOrgFilterItem[]) =>
    listed.length > 0 && (
      <Group heading={t('explorer.picker.orgs')}>
        <ul>
          {listed.map((entry) => {
            const selected = entry.slug === currentListed?.org.slug;
            return (
              <li key={entry.slug}>
                <button
                  ref={(element) => {
                    if (element) orgRefs.current.set(entry.slug, element);
                    else orgRefs.current.delete(entry.slug);
                  }}
                  type="button"
                  aria-current={selected || undefined}
                  onClick={() => enterOrg(entry.slug)}
                  className={rowClass(selected)}
                >
                  <OrgAvatar org={entry} />
                  <RowText
                    label={entry.name}
                    detail={
                      selected && currentListed
                        ? t('explorer.picker.selected', {
                            name: resolveLocalizedText(currentListed.name, gameLocale) || currentListed.slug,
                          })
                        : undefined
                    }
                  />
                  <span className="shrink-0 text-xs font-normal text-slate-400">
                    {entry.activeCount > 0
                      ? t('explorer.picker.activeCount', { count: entry.activeCount })
                      : t('explorer.picker.archivedOnly')}
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      </Group>
    );

  const renderSearch = () => {
    const foundOrgs = orgs.length > 1 ? orgs.filter((entry) => matches(entry.name, entry.slug)) : [];
    const found = (['active', 'archived'] as const).flatMap((status) =>
      filterPublicRulesets(publicRulesets, { status, orgSlug: '', query, locale: gameLocale }),
    );
    const first = leading.filter((option) => matches(option.label));
    const foundRows = found.map((rs) => rulesetRow(rs, true)).filter((row) => !leadingValues.has(row.value));
    const foundValues = new Set([...leadingValues, ...foundRows.map((row) => row.value)]);
    const recent = recentRows.filter((row) => !foundValues.has(row.value) && matches(row.label, row.detail));
    const other = others.filter((option) => matches(option.label));
    if (first.length + foundOrgs.length + foundRows.length + recent.length + other.length === 0) {
      return (
        <p role="status" className="px-2 py-4 text-center text-sm text-slate-400">
          {t('common.noMatches', { query: query.trim() })}
        </p>
      );
    }
    return (
      <>
        {renderRows(first, leadingHeading)}
        {renderOrgs(foundOrgs)}
        {renderRows(foundRows, t('explorer.picker.rulesets'))}
        {renderRows(recent, t('explorer.picker.recent'))}
        {renderRows(other, t('explorer.picker.other'))}
      </>
    );
  };

  const renderOrg = (org: PublicOrgFilterItem) => {
    const counts = countRulesetsByStatus(publicRulesets, org.slug);
    const status =
      chosenStatus ??
      (currentListed?.org.slug === org.slug
        ? getEffectiveStatus(currentListed)
        : counts.active > 0
          ? 'active'
          : 'archived');
    const rows = filterPublicRulesets(publicRulesets, { status, orgSlug: org.slug, query: '', locale: gameLocale }).map(
      (rs) => rulesetRow(rs, false),
    );
    const title = (
      <>
        <OrgAvatar org={org} />
        <RowText label={org.name} detail={enteredOrg ? t('explorer.picker.back') : undefined} />
      </>
    );
    return (
      <div role="group" aria-label={t('explorer.picker.rulesetsOf', { org: org.name })}>
        {enteredOrg ? (
          <button ref={backRef} type="button" onClick={leaveOrg} className={rowClass(false)}>
            <ChevronLeft className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            {title}
          </button>
        ) : (
          <div className="flex items-center gap-2.5 p-2 text-sm text-slate-200">{title}</div>
        )}
        <div
          className="mx-2 my-1.5 inline-flex rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5 text-xs"
          role="group"
          aria-label={t('explorer.filter.statusLabel')}
        >
          {(['active', 'archived'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={status === option}
              onClick={() => setChosenStatus(option)}
              className={`rounded-md px-2 py-1 font-semibold transition ${
                status === option ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t(`explorer.filter.${option}`, { count: counts[option] })}
            </button>
          ))}
        </div>
        {rows.length > 0 ? (
          renderRows(rows)
        ) : (
          <p className="px-2 py-4 text-center text-sm text-slate-400">{t('explorer.picker.none')}</p>
        )}
      </div>
    );
  };

  const renderRootRest = () => {
    // The marked organization already names the ruleset in force.
    const recent = recentRows.filter((row) => !currentListed || row.value !== value);
    const shown = showsAllRecent ? recent : recent.slice(0, RECENT_SHOWN);
    return (
      <>
        {renderRows(
          shown,
          t('explorer.picker.recent'),
          shown.length < recent.length && (
            <button
              type="button"
              onClick={() => {
                setShowsAllRecent(true);
                panelRef.current?.focus({ preventScroll: true });
              }}
              className="w-full rounded-lg px-2 py-2 text-left text-xs font-semibold text-sky-300 transition hover:bg-slate-800/70"
            >
              {t('review.showAll', { count: recent.length })}
            </button>
          ),
        )}
        {renderRows(others, t('explorer.picker.other'))}
      </>
    );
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
        onClick={() => (open ? setOpen(false) : openPanel())}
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
          tabIndex={-1}
          aria-label={t('explorer.selectRuleset')}
          className="absolute left-0 right-0 top-full z-10 mt-1.5 flex max-h-[min(32rem,70dvh)] flex-col rounded-2xl border border-slate-700 bg-[#0f1420] shadow-2xl shadow-black/80 focus:outline-none sm:right-auto sm:w-[30rem] sm:max-w-full"
        >
          {publicRulesets.length > 0 && (
            <div className="shrink-0 border-b border-slate-800 p-2.5">
              <SearchInput value={query} onChange={setQuery} placeholder={t('explorer.filter.searchPlaceholder')} />
            </div>
          )}
          {/* A new level starts at its top. */}
          <div
            key={isSearching ? 'search' : (enteredOrg?.slug ?? '')}
            className="min-h-0 space-y-2 overflow-y-auto p-2"
          >
            {isSearching ? (
              renderSearch()
            ) : (
              <>
                {!enteredOrg && renderRows(leading, leadingHeading)}
                {shownOrg ? renderOrg(shownOrg) : renderOrgs(orgs)}
                {!enteredOrg && renderRootRest()}
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

const rowClass = (selected: boolean, isDisabled = false): string =>
  `flex w-full items-center gap-2.5 rounded-lg p-2 text-left text-sm transition ${
    isDisabled
      ? 'cursor-not-allowed text-slate-400'
      : `hover:bg-slate-800/70 ${selected ? 'bg-sky-600/20 font-semibold text-sky-50' : 'text-slate-200'}`
  }`;

function Group({ heading, children }: { heading?: string; children: React.ReactNode }): React.JSX.Element {
  if (!heading) return <>{children}</>;
  return (
    <div role="group" aria-label={heading}>
      <h3 className="px-2 pb-1 pt-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">{heading}</h3>
      {children}
    </div>
  );
}

function RowText({ label, detail, note }: { label: string; detail?: string; note?: string }): React.JSX.Element {
  return (
    <span className="wrap-anywhere min-w-0 flex-1">
      {label}
      {detail && <span className="block text-xs font-normal text-slate-400">{detail}</span>}
      {note && <span className="block text-xs font-normal text-slate-400">{note}</span>}
    </span>
  );
}

function OrgAvatar({ org }: { org: PublicOrgFilterItem }): React.JSX.Element {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return org.avatarUrl && org.avatarUrl !== failedUrl ? (
    <img
      src={org.avatarUrl}
      alt=""
      loading="lazy"
      onError={() => setFailedUrl(org.avatarUrl)}
      className="h-7 w-7 shrink-0 rounded-lg object-cover"
    />
  ) : (
    <span
      aria-hidden="true"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-700 text-xs font-bold text-slate-200"
    >
      {[...org.name][0]?.toUpperCase()}
    </span>
  );
}
