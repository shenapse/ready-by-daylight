import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Backpack,
  ChevronDown,
  ChevronRight,
  GitCompare,
  GitCompareArrows,
  Layers,
  LayoutDashboard,
  Library,
  type LucideIcon,
  Menu,
  ScrollText,
  Skull,
  Swords,
  X,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { summarizeImpact } from '../../lib/changeImpact';
import { findLookupEntry, lookupFilterOf } from '../../lib/lookup';
import { PLACE_GROUPS, placeOfChange, type PreviewTab } from '../../lib/projectPreview';
import { useDialog } from '../../lib/useDialog';
import { usePreview } from './context';
import { useLookupLabel } from './parts';

export const PLACE_ICONS: Record<PreviewTab, LucideIcon> = {
  overview: LayoutDashboard,
  general: ScrollText,
  killers: Skull,
  groups: Layers,
  equipment: Backpack,
  pool: Library,
  health: Activity,
  changes: GitCompare,
  build: Swords,
  compare: GitCompareArrows,
};

const BADGE_TONES = {
  bad: 'bg-rose-500 text-white',
  warning: 'bg-amber-400 text-slate-950',
  info: 'bg-sky-500/30 text-sky-100 ring-1 ring-sky-500/50',
} as const;

interface PlaceBadge {
  count: number;
  tone: keyof typeof BADGE_TONES;
  /** What the number counts, for a tooltip and for screen readers. */
  label: string;
}

/** How many changes of the draft each place holds. */
export function useUnsavedByPlace(): ReadonlyMap<PreviewTab, number> {
  const { editing } = usePreview();
  const unsaved = editing?.changes;
  return useMemo(() => {
    const counts = new Map<PreviewTab, number>();
    for (const change of unsaved ?? []) counts.set(placeOfChange(change), (counts.get(placeOfChange(change)) ?? 0) + 1);
    return counts;
  }, [unsaved]);
}

/** What needs attention in each place: problems, the effect of the changes, and edits that are not saved yet. */
function usePlaceBadges(): Partial<Record<PreviewTab, PlaceBadge>> {
  const { t } = useI18n();
  const { health, sourceHealth, comparison, ruleset, trial } = usePreview();
  const matchups = useMemo(() => (comparison ? summarizeImpact(comparison.diff, comparison.before, ruleset).matchups.length : 0), [comparison, ruleset]);
  const unsaved = useUnsavedByPlace();
  return useMemo(() => {
    const badges: Partial<Record<PreviewTab, PlaceBadge>> = {};
    // Nobody saves in the trial, so there the changes are only made.
    for (const [place, count] of unsaved) badges[place] = { count, tone: 'warning', label: t(trial ? 'studio.edit.changedHere' : 'studio.place.unsaved', { count }) };
    const errors = health.errors + (sourceHealth?.errors ?? 0);
    if (errors + health.warnings > 0) {
      badges.health = {
        count: errors || health.warnings,
        tone: errors > 0 ? 'bad' : 'warning',
        label: t('workspace.diagnostics', { errors, warnings: health.warnings }),
      };
    }
    if (matchups > 0) badges.changes = { count: matchups, tone: 'info', label: t('studio.badge.changes', { count: matchups }) };
    return badges;
  }, [unsaved, health, sourceHealth, matchups, trial, t]);
}

/** Where the author is, from the place down to what is open in it. */
export function usePlaceTrail(): string[] {
  const { t } = useI18n();
  const { search, ruleset, editing, killerName, groupName, nameOf } = usePreview();
  const lookupLabel = useLookupLabel();
  const place = search.tab ?? 'overview';
  const trail = [t(`studio.place.${place}`)];
  const killer = search.killer !== undefined && Object.hasOwn(ruleset.killers, search.killer) ? search.killer : undefined;
  if (place === 'killers' && killer) trail.push(killerName(killer), t(`studio.section.${search.section ?? 'basics'}`));
  if (place === 'build' && killer) trail.push(killerName(killer));
  if (place === 'groups') {
    const group = ruleset.groups.find(({ slug }) => slug === search.group) ?? ruleset.groups[0];
    if (group) trail.push(groupName(group.slug));
    if (group && editing) trail.push(t(`studio.section.${search.groupSection ?? 'basics'}`));
  }
  // Only editing are these divided into parts.
  if (place === 'general' && editing) trail.push(t(`studio.section.${search.generalSection ?? 'basics'}`));
  if (place === 'pool' && editing) trail.push(t(`manage.poolCategory.${search.poolSection ?? 'killers'}`));
  if (place === 'equipment') {
    const entry = findLookupEntry(search.category, search.entity);
    const filter = lookupFilterOf(search);
    if (entry) trail.push(lookupLabel(entry.kind), nameOf(entry.categories[0]!, entry.slug));
    else if (filter !== 'all') trail.push(lookupLabel(filter));
  }
  return trail;
}

/** Places whose parts alone could be anywhere have a name for phones. */
const SHORT_PLACES: readonly PreviewTab[] = ['general', 'pool', 'equipment'];

/**
 * The trail in one line. What does not fit is cut off, last of all the name of what is open: the killer,
 * the group or the looked-up entry. On a phone the icon of the place stands for its name next to one of
 * these; next to a mere part of the place, its name is what matters, in short.
 */
export function PlaceTrail({ className = '' }: { className?: string }): React.JSX.Element {
  const { search } = usePreview();
  const trail = usePlaceTrail();
  const place = search.tab ?? 'overview';
  const Icon = PLACE_ICONS[place];
  const { t } = useI18n();
  const iconOnly = trail.length >= 3 || (trail.length === 2 && (place === 'groups' || place === 'build'));
  const named = trail.length === 2 && !iconOnly;
  const short = named && SHORT_PLACES.includes(place) ? t(`studio.place.${place}.short`) : null;
  // A looked-up entry comes after its kind, everything else right after the place.
  const main = place === 'equipment' ? trail.length - 1 : Math.min(1, trail.length - 1);
  return (
    <span title={trail.join(' › ')} className={`min-w-0 items-center gap-1 whitespace-nowrap text-xs ${className}`}>
      {iconOnly && <Icon className="h-4 w-4 shrink-0 text-slate-300 sm:hidden" aria-hidden="true" />}
      {trail.map((part, index) => (
        <React.Fragment key={index}>
          {index > 0 && <ChevronRight className={`h-3 w-3 shrink-0 text-slate-500 ${index === 1 && iconOnly ? 'max-sm:hidden' : ''}`} aria-hidden="true" />}
          <span
            className={`min-w-[2em] truncate ${index === main ? '' : 'shrink-[4]'} ${index === 0 ? 'font-bold text-slate-100' : 'text-slate-300'} ${
              !named ? '' : index === 0 ? 'max-sm:shrink-0' : 'max-sm:shrink-[4]'
            } ${index === 0 && iconOnly ? 'max-sm:sr-only' : ''}`}
          >
            {index === 0 && short !== null ? (
              <>
                <span className="sm:hidden">{short}</span>
                <span className="max-sm:hidden">{part}</span>
              </>
            ) : (
              part
            )}
          </span>
        </React.Fragment>
      ))}
    </span>
  );
}

/** Every place of the author view by purpose, with what needs attention in it. */
function PlaceList({ onGo }: { onGo?: () => void }): React.JSX.Element {
  const { t } = useI18n();
  const { search, go, editing } = usePreview();
  const badges = usePlaceBadges();
  const current = search.tab ?? 'overview';
  const item = (place: PreviewTab) => {
    const Icon = PLACE_ICONS[place];
    const badge = badges[place];
    return (
      <li key={place}>
        <button
          type="button"
          aria-current={place === current ? 'page' : undefined}
          onClick={() => {
            // The selections of the other places stay, so that coming back finds them as they were.
            if (place !== current) go.tab(place);
            onGo?.();
          }}
          className={`flex min-h-10 w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-xs font-semibold transition ${
            place === current ? 'border-sky-500 bg-sky-600/30 text-sky-50' : 'border-transparent text-slate-300 hover:border-slate-700 hover:bg-slate-800/50'
          }`}
        >
          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{t(`studio.place.${place}`)}</span>
          {badge && (
            <span title={badge.label} className={`shrink-0 rounded-full px-1.5 text-xs font-bold leading-5 ${BADGE_TONES[badge.tone]}`}>
              <span aria-hidden="true">{badge.count}</span>
              <span className="sr-only">{badge.label}</span>
            </span>
          )}
        </button>
      </li>
    );
  };
  return (
    <div className="space-y-3">
      <ul>{item('overview')}</ul>
      {PLACE_GROUPS.map(({ id, places }) => {
        const heading = t(id === 'edit' && !editing ? 'studio.placeGroup.view' : `studio.placeGroup.${id}`);
        return (
          <div key={id} role="group" aria-label={heading} className="space-y-1">
            <p className="px-2.5 text-xs font-bold text-slate-500">{heading}</p>
            <ul className="space-y-0.5">{places.map(item)}</ul>
          </div>
        );
      })}
    </div>
  );
}

/** The menu beside the content, on screens with room for it. */
export function PlaceSidebar(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <nav
      aria-label={t('studio.tabs')}
      // Between the rail of the editor and the bar of the draft.
      className="hidden rounded-2xl border border-slate-800 bg-[#111623] p-2 lg:sticky lg:top-[var(--editor-top)] lg:block lg:max-h-[calc(100dvh-var(--editor-top)-var(--editor-bottom))] lg:overflow-y-auto"
    >
      <PlaceList />
    </nav>
  );
}

/** The menu on a narrow screen: a button that names where the author is, and opens the list. */
export function PlaceButton(): React.JSX.Element {
  const { t } = useI18n();
  const trail = usePlaceTrail().join(' › ');
  // Problems show wherever the author is; the rest can wait until the menu is open.
  const issues = usePlaceBadges().health;
  const name = issues ? t('studio.place.openIssues', { trail, issues: issues.label }) : t('studio.place.open', { trail });
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDialog(panel, open, close);
  // Turning a tablet may bring up the sidebar, which hides the sheet: it must not go on holding the page.
  useEffect(() => {
    if (!open) return;
    const wide = window.matchMedia('(min-width: 64rem)');
    wide.addEventListener('change', close);
    return () => wide.removeEventListener('change', close);
  }, [open, close]);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={name}
        title={name}
        onClick={() => setOpen(true)}
        className="flex h-10 min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0b0f19] px-2 text-left sm:gap-2 sm:px-3 transition hover:border-slate-500 lg:hidden"
      >
        <span className="relative shrink-0">
          <Menu className="h-4 w-4 text-sky-300" aria-hidden="true" />
          {issues && (
            <span
              className={`absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full ring-2 ring-[#0b0f19] sm:hidden ${issues.tone === 'bad' ? 'bg-rose-500' : 'bg-amber-400'}`}
              aria-hidden="true"
            />
          )}
        </span>
        <PlaceTrail className="flex flex-1" />
        {issues && (
          <span className={`shrink-0 rounded-full px-1.5 text-xs font-bold leading-5 max-sm:hidden ${BADGE_TONES[issues.tone]}`} aria-hidden="true">
            {issues.count}
          </span>
        )}
        <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 max-sm:hidden" aria-hidden="true" />
      </button>
      {/* On the page itself, not in the rail: its blur would confine the sheet to the rail. */}
      {open &&
        createPortal(
          <div className="fixed inset-0 z-50 flex touch-none items-end bg-black/75 backdrop-blur-xs lg:hidden" onClick={close}>
            <div
              ref={panel}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label={t('studio.tabs')}
              className="flex max-h-[85dvh] w-full flex-col rounded-t-2xl border border-b-0 border-slate-700 bg-[#111623] pb-[env(safe-area-inset-bottom)] shadow-2xl focus:outline-none"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3">
                <h2 className="text-sm font-bold text-slate-100">{t('studio.tabs')}</h2>
                <button
                  type="button"
                  aria-label={t('common.close')}
                  onClick={close}
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <nav aria-label={t('studio.tabs')} className="min-h-0 touch-pan-y overflow-y-auto overscroll-contain p-2">
                <PlaceList onGo={close} />
              </nav>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
