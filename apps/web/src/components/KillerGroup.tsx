import React from 'react';
import type { BuildLoadout } from '@rbd/core';
import { Shield, Skull, Swords, Users, type LucideIcon } from 'lucide-react';
import { useI18n } from '../i18n';
import { countSheets, type HeadingBlock, killerName, matchupName, NO_KILLER, type SectionKind, type SheetSection } from '../lib/gallery';
import { EntityIcon } from './EntityIcon';

const SECTION_ICONS: Record<SectionKind, LucideIcon> = { killer: Skull, survivor: Users, full_squad: Swords };
const SECTION_PANEL = 'space-y-2 rounded-xl border border-slate-800 bg-[#111623] p-2 sm:p-2.5';

/** Right below the site header, which has a second row on phones. The preview's dialog has a padding to make up for. */
const STICKY_TOP = { page: 'top-[5.5rem] sm:top-14', embed: 'top-0', preview: '-top-4' } as const;
type Surface = keyof typeof STICKY_TOP;
type Level = 'h2' | 'h3' | 'h4' | 'h5' | 'h6';

const Count = ({ value }: { value: number }) => <span className="shrink-0 text-xs font-normal text-slate-400">({value})</span>;

/** Whose builds follow. It stays in view, because the cards show the face again only to mark a violation. */
function KillerHeading({
  killer,
  name,
  count,
  note,
  surface,
  prominent,
  level: Level,
}: {
  /** A Killer's slug or `NO_KILLER`. */
  killer: string;
  name: string;
  /** Left out where it can only be one. */
  count?: number;
  note?: React.ReactNode;
  surface: Surface;
  prominent: boolean;
  level: Level;
}): React.JSX.Element {
  const { t } = useI18n();
  const face = `shrink-0 rounded-md ${prominent ? 'h-12 w-12 sm:h-16 sm:w-16' : 'h-10 w-10 sm:h-12 sm:w-12'}`;
  return (
    <>
      <Level
        className={`sticky z-20 flex items-center gap-3 rounded-lg border border-slate-700 bg-[#171d2d]/95 p-1 pr-3 font-bold text-slate-100 shadow-lg shadow-black/40 backdrop-blur-md short:static ${prominent ? 'text-xl sm:text-2xl' : 'text-base'} ${STICKY_TOP[surface]}`}
      >
        {killer === NO_KILLER ? (
          <span className={`flex items-center justify-center bg-amber-950/40 text-amber-300 ${face}`}>
            <Shield className={prominent ? 'h-8 w-8' : 'h-6 w-6'} aria-hidden="true" />
          </span>
        ) : (
          <EntityIcon category="killer" slug={killer} role="killer" alt="" className={face} />
        )}
        <span className="wrap-anywhere min-w-0">{name}</span>
        {count !== undefined && <Count value={count} />}
        {note}
      </Level>
      {killer === NO_KILLER && <p className="px-1 text-xs text-slate-400">{t('gallery.commonRulesNote')}</p>}
    </>
  );
}

function SectionTitle({ kind, label, count }: { kind: SectionKind; label?: string; count: number }): React.JSX.Element {
  const { t } = useI18n();
  const Icon = SECTION_ICONS[kind];
  return (
    <>
      <Icon className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
      {label ?? t(kind === 'full_squad' ? 'watch.build.mode.full_squad' : `crafter.role.${kind}`)}
      <Count value={count} />
    </>
  );
}

/** For a heading, for the sides below it, and for the cards below those. */
export type HeadingLevels = readonly [Level, Level, Level];

/** Where a card stands. */
export interface CardPlace {
  /** A heading above names the Killer and the side. Otherwise the card does. */
  underKiller: boolean;
  heading: Level;
}

/**
 * Builds by Killer, each side in a panel of its own. Watch and Gallery share it. Builds that are the only one
 * for their Killer share a plain grid instead: they have nothing to do with each other. If `prominent`, each
 * has its heading there.
 */
export function KillerGroups<T extends { build: BuildLoadout }>({
  blocks,
  gameLocale,
  surface,
  headings: [groupLevel, sectionLevel, cardLevel],
  prominent = false,
  note,
  children,
}: {
  blocks: readonly HeadingBlock<T>[];
  gameLocale: string;
  surface: Surface;
  headings: HeadingLevels;
  /** For readers who first look for a Killer: larger headings, also for a Killer with one build. */
  prominent?: boolean;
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
            <div key={`alone-${blocks.slice(0, index).filter((block) => block.alone).length}`} className="gallery-sheets gallery-sheets-alone">
              {sections.map((section) =>
                prominent ? (
                  <section key={section.killer} className="min-w-0 space-y-2">
                    <KillerHeading
                      killer={section.killer}
                      name={matchupName(t, section, gameLocale)}
                      surface={surface}
                      prominent
                      level={groupLevel}
                    />
                    {children(section, { underKiller: true, heading: sectionLevel })}
                  </section>
                ) : (
                  <React.Fragment key={section.killer}>{children(section, { underKiller: false, heading: groupLevel })}</React.Fragment>
                ),
              )}
            </div>
          );
        }
        // With one side only, the heading names it. "Full match" and the common rules name no Killer or no side.
        const [first] = sections;
        const isOneSided = sections.length === 1 && first!.kind !== 'full_squad';
        const cards = (section: SheetSection<T>) => (
          <div className={`gallery-sheets gallery-sheets-${section.kind}`}>
            {children(section, { underKiller: true, heading: isOneSided ? sectionLevel : cardLevel })}
          </div>
        );
        return (
          <section key={killer} className="space-y-2">
            <KillerHeading
              killer={killer}
              name={
                isOneSided ? matchupName(t, first!, gameLocale) : killer === NO_KILLER ? t('gallery.commonRules') : killerName(killer, gameLocale)
              }
              count={countSheets(sections)}
              note={note?.(sections.flatMap(({ sheets }) => sheets))}
              surface={surface}
              prominent={prominent}
              level={groupLevel}
            />
            {isOneSided ? (
              <div className={SECTION_PANEL}>{cards(first!)}</div>
            ) : (
              sections.map((section) => (
                <section key={section.kind} className={SECTION_PANEL}>
                  <SectionLevel className="flex flex-wrap items-center gap-x-2 text-sm font-bold text-slate-100">
                    <SectionTitle kind={section.kind} label={matchupName(t, section, gameLocale)} count={section.sheets.length} />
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
