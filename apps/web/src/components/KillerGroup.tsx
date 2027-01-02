import React from 'react';
import type { BuildLoadout } from '@rbd/core';
import { Shield, Skull, Users, type LucideIcon } from 'lucide-react';
import { useI18n } from '../i18n';
import { countSheets, type GalleryKind, type HeadingBlock, headingName, killerName, NO_KILLER, type SheetSection } from '../lib/gallery';
import { EntityIcon } from './EntityIcon';
import { SheetGrid } from './SheetGrid';

export const SECTION_ICONS: Record<GalleryKind, LucideIcon> = { killer: Skull, survivor: Users };
const SECTION_PANEL = 'space-y-2 rounded-xl border border-slate-800 bg-[#111623] p-2 sm:p-2.5';

/** Below the site header, and below a bar of the list that sticks there as well: see `useBarHeight`. */
const STICKY = 'sticky top-[calc(5.5rem+var(--bar-height,0px))] z-20 shadow-lg shadow-black/40 backdrop-blur-md sm:top-[calc(3.5rem+var(--bar-height,0px))] short:static';
type Level = 'h2' | 'h3' | 'h4' | 'h5' | 'h6';

const Count = ({ value }: { value: number }) => <span className="shrink-0 text-xs font-normal text-slate-400">({value})</span>;

/** What has not been checked, for builds that name no Killer. */
function CommonRulesNote({ killer }: { killer: string }): React.JSX.Element | null {
  const { t } = useI18n();
  return killer === NO_KILLER ? <p className="px-1 text-xs text-slate-400">{t('gallery.commonRulesNote')}</p> : null;
}

/**
 * Whose builds follow. In Build Watch it stays in view, because the cards show the face again only to mark a
 * violation. In a gallery it scrolls away: the filter bar stays there, and names the Killer whose builds are in view.
 */
function KillerHeading({
  killer,
  name,
  count,
  note,
  sticky,
  level: Level,
}: {
  /** A Killer's slug or `NO_KILLER`. */
  killer: string;
  name: string;
  /** Left out where it can only be one. */
  count?: number;
  note?: React.ReactNode;
  sticky: boolean;
  level: Level;
}): React.JSX.Element {
  const face = 'h-10 w-10 shrink-0 rounded-md sm:h-12 sm:w-12';
  return (
    <>
      <Level
        className={`flex items-center gap-3 rounded-lg border border-slate-700 bg-[#171d2d]/95 p-1 pr-3 text-base font-bold text-slate-100 ${sticky ? STICKY : ''}`}
      >
        {killer === NO_KILLER ? (
          <span className={`flex items-center justify-center bg-amber-950/40 text-amber-300 ${face}`}>
            <Shield className="h-6 w-6" aria-hidden="true" />
          </span>
        ) : (
          <EntityIcon category="killer" slug={killer} role="killer" alt="" className={face} />
        )}
        <span className="wrap-anywhere min-w-0">{name}</span>
        {count !== undefined && <Count value={count} />}
        {note}
      </Level>
      <CommonRulesNote killer={killer} />
    </>
  );
}

function SectionTitle({ kind, count }: { kind: GalleryKind; count: number }): React.JSX.Element {
  const { t } = useI18n();
  const Icon = SECTION_ICONS[kind];
  return (
    <>
      <Icon className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
      {t(`crafter.role.${kind}`)}
      <Count value={count} />
    </>
  );
}

/** For a heading, for the sides below it, and for the cards below those. */
export type HeadingLevels = readonly [Level, Level, Level];

/** Where a card stands. */
export interface CardPlace {
  /** A heading above names the Killer. Otherwise the card does. */
  underKiller: boolean;
  heading: Level;
}

/**
 * Builds by Killer, each side in a panel of its own. Watch and Gallery share it. Builds that are the only one
 * for their Killer share a plain grid instead: they have nothing to do with each other.
 */
export function KillerGroups<T extends { build: BuildLoadout }>({
  blocks,
  gameLocale,
  headings: [groupLevel, sectionLevel, cardLevel],
  sticky = true,
  hideKiller = false,
  note,
  children,
}: {
  blocks: readonly HeadingBlock<T>[];
  gameLocale: string;
  headings: HeadingLevels;
  /** Headings stay in view. Off where something else does and names the Killer. */
  sticky?: boolean;
  /** All builds are for one Killer, whom the page names already. */
  hideKiller?: boolean;
  /** Stands at the end of a heading. */
  note?: (members: readonly T[]) => React.ReactNode;
  /** The cards of one section. */
  children: (section: SheetSection<T>, place: CardPlace) => React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const SectionLevel = sectionLevel;
  return (
    <>
      {blocks.map(({ key: killer, alone, sections }, index) => {
        if (alone) {
          return (
            // Not by its first Killer: when that build goes, the other cards keep their state and the focus.
            <React.Fragment key={`alone-${blocks.slice(0, index).filter((block) => block.alone).length}`}>
              {hideKiller && <CommonRulesNote killer={killer} />}
              <SheetGrid kind="alone">
                {sections.map((section) => (
                  <React.Fragment key={section.killer}>{children(section, { underKiller: hideKiller, heading: groupLevel })}</React.Fragment>
                ))}
              </SheetGrid>
            </React.Fragment>
          );
        }
        // With one side only, the heading stands for it and the panel needs no title.
        const [first] = sections;
        const isOneSided = sections.length === 1;
        const cards = (section: SheetSection<T>) => (
          <SheetGrid kind={section.kind}>
            {children(section, { underKiller: true, heading: isOneSided ? sectionLevel : cardLevel })}
          </SheetGrid>
        );
        return (
          <section key={killer} data-killer={killer} className="space-y-2">
            {hideKiller ? (
              <CommonRulesNote killer={killer} />
            ) : (
              <KillerHeading
                killer={killer}
                name={killer === NO_KILLER ? t('gallery.commonRules') : killerName(killer, gameLocale)}
                count={countSheets(sections)}
                note={note?.(sections.flatMap(({ sheets }) => sheets))}
                sticky={sticky}
                level={groupLevel}
              />
            )}
            {isOneSided ? (
              <div className={SECTION_PANEL}>{cards(first!)}</div>
            ) : (
              sections.map((section) => (
                <section key={section.kind} className={SECTION_PANEL}>
                  <SectionLevel className="flex flex-wrap items-center gap-x-2 text-sm font-bold text-slate-100">
                    <SectionTitle kind={section.kind} count={section.sheets.length} />
                  </SectionLevel>
                  {cards(section)}
                </section>
              ))
            )}
          </section>
        );
      })}
    </>
  );
}
