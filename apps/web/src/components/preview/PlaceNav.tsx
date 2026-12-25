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
import { LOOKUP_CATEGORIES, PLACE_GROUPS, placeOfChange, type PreviewTab } from '../../lib/projectPreview';
import { DEFAULT_RULE_CATEGORY } from '../../lib/ruleCategories';
import { useDialog } from '../../lib/useDialog';
import { usePreview } from './context';
import { categoryLabel } from './parts';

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

/** What needs attention in each place: problems, the effect of the changes, and edits that are not saved yet. */
function usePlaceBadges(): Partial<Record<PreviewTab, PlaceBadge>> {
  const { t } = useI18n();
  const { health, sourceHealth, comparison, ruleset, editing } = usePreview();
  const matchups = useMemo(() => (comparison ? summarizeImpact(comparison.diff, comparison.before, ruleset).matchups.length : 0), [comparison, ruleset]);
  const unsaved = editing?.changes;
  return useMemo(() => {
    const badges: Partial<Record<PreviewTab, PlaceBadge>> = {};
    const counts = new Map<PreviewTab, number>();
    for (const change of unsaved ?? []) counts.set(placeOfChange(change), (counts.get(placeOfChange(change)) ?? 0) + 1);
    for (const [place, count] of counts) badges[place] = { count, tone: 'warning', label: t('studio.place.unsaved', { count }) };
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
  }, [unsaved, health, sourceHealth, matchups, t]);
}

/** Where the author is, from the place down to what is open in it. */
export function usePlaceTrail(): string[] {
  const { t } = useI18n();
  const { search, ruleset, killerName, groupName, nameOf } = usePreview();
  const place = search.tab ?? 'overview';
  const trail = [t(`studio.place.${place}`)];
  const killer = search.killer !== undefined && Object.hasOwn(ruleset.killers, search.killer) ? search.killer : undefined;
  if (place === 'killers' && killer) trail.push(killerName(killer), t(`studio.killers.section.${search.section ?? 'basics'}`));
  if (place === 'build' && killer) trail.push(killerName(killer));
  if (place === 'groups') {
    const group = ruleset.groups.find(({ slug }) => slug === search.group) ?? ruleset.groups[0];
    if (group) trail.push(groupName(group.slug));
  }
  if (place === 'equipment') {
    const category = LOOKUP_CATEGORIES.find((option) => option === search.category) ?? DEFAULT_RULE_CATEGORY;
    trail.push(categoryLabel(t, category));
    if (search.entity !== undefined) trail.push(nameOf(category, search.entity));
  }
  return trail;
}

/** The trail in one line, with the place itself standing out. */
export function PlaceTrail({ className = '' }: { className?: string }): React.JSX.Element {
  const trail = usePlaceTrail();
  return (
    <span className={`min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-xs ${className}`}>
      {trail.map((part, index) => (
        <React.Fragment key={index}>
          {index > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" aria-hidden="true" />}
          <span className={`min-w-0 break-words ${index === 0 ? 'font-bold text-slate-100' : 'text-slate-300'}`}>{part}</span>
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
            go.select({ tab: place === 'overview' ? undefined : place });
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
      // Below the site's header and the page's own, whose height the page measures; above the bar of the draft.
      className="hidden rounded-2xl border border-slate-800 bg-[#111623] p-2 lg:sticky lg:top-[calc(4.5rem+var(--preview-header,6rem))] lg:block lg:max-h-[calc(100dvh-11rem-var(--preview-header,6rem))] lg:overflow-y-auto"
    >
      <PlaceList />
    </nav>
  );
}

/** The menu on a narrow screen: a button that names where the author is, and opens the list. */
export function PlaceButton(): React.JSX.Element {
  const { t } = useI18n();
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
        aria-label={t('studio.place.open')}
        onClick={() => setOpen(true)}
        className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-left transition hover:border-slate-500 lg:hidden"
      >
        <Menu className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
        <PlaceTrail className="flex flex-1" />
        <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
      </button>
      {/* On the page itself, not in the header: its blur would confine the sheet to the header. */}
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
