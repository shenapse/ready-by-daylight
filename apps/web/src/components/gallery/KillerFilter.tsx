import React, { type RefObject } from 'react';
import { ChevronDown, Shield, Skull, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { headingName, NO_KILLER } from '../../lib/gallery';
import { useTopKiller } from '../../lib/useTopKiller';
import { EntityIcon } from '../EntityIcon';
import { SlotPickerModal, type SlotPickerConfig } from '../SlotPickerModal';
import { FOCUS_OUTLINE, SELECTED_TAB } from '../ui';

const ignore = () => undefined;
const NEUTRAL = 'border-slate-700 bg-[#0b0f19] text-slate-200';
/** Of one width, so that another name moves nothing beside it. On phones it takes what the row has left. */
const WIDTH = 'min-w-0 max-sm:flex-1 sm:w-48 sm:shrink-0';
const CHIP = 'flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-xl border px-1.5 text-xs font-semibold sm:gap-2 sm:px-2';

function Face({ killer }: { killer: string | undefined }): React.JSX.Element {
  if (!killer) return <Skull className="h-4 w-4 shrink-0" aria-hidden="true" />;
  if (killer === NO_KILLER) return <Shield className="h-4 w-4 shrink-0" aria-hidden="true" />;
  return <EntityIcon category="killer" slug={killer} role="killer" alt="" className="h-7 w-7 shrink-0 rounded-md" />;
}

/**
 * The Killer of the list, by face and name. With a filter, it is the one that was chosen, in the color of a
 * choice and with a button to take it back. Without one, it follows the builds in view and says so to screen
 * readers only when they reach it: it is no live region, so that scrolling stays silent.
 */
export function KillerFilter({
  value,
  isLocked = false,
  gameLocale,
  first,
  bar,
  list,
  layout,
  onOpen,
  onClear,
}: {
  value: string | undefined;
  /** Of a fixed embed: only says which Killer it is. */
  isLocked?: boolean;
  gameLocale: string;
  /** The Killers in the list, in its order. */
  first: readonly string[];
  bar: RefObject<HTMLElement | null>;
  list: RefObject<HTMLElement | null>;
  /** See `useTopKiller`. */
  layout: unknown;
  onOpen: () => void;
  onClear: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const top = useTopKiller(bar, list, !value && !isLocked, layout);
  // What was measured may be filtered out by now.
  const inView = top !== null && first.includes(top) ? top : first[0];
  const shown = value ?? inView;
  const all = t('gallery.filter.allKillers');
  const name = shown ? headingName(t, { killer: shown }, gameLocale) : all;
  const label = t('gallery.filter.killer');

  if (isLocked) {
    return (
      <div className={`${WIDTH} ${CHIP.replace('flex-1', '')} ${NEUTRAL}`}>
        <Face killer={shown} />
        <span className="sr-only">{label}: </span>
        <span className="truncate">{name}</span>
      </div>
    );
  }
  return (
    <div className={`flex items-center gap-1 ${WIDTH} ${value ? 'max-sm:min-w-20' : ''}`}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={!value && inView ? t('gallery.filter.killerInView', { killer: name }) : `${label}: ${name}`}
        title={name}
        onClick={onOpen}
        className={`${CHIP} transition ${FOCUS_OUTLINE} ${value ? SELECTED_TAB : `${NEUTRAL} hover:border-slate-500`}`}
      >
        <Face killer={shown} />
        <span className="min-w-0 flex-1 truncate text-left">{name}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 opacity-75 ${value ? 'max-sm:hidden' : 'max-[359px]:hidden'}`} aria-hidden="true" />
      </button>
      {value && (
        <button
          type="button"
          aria-label={t('gallery.filter.clearKiller')}
          title={t('gallery.filter.clearKiller')}
          onClick={onClear}
          className={`flex h-9 w-7 shrink-0 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-slate-100 ${FOCUS_OUTLINE}`}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/**
 * Narrows the gallery to one Killer, chosen by face or name as in the Crafter, or to the common rules. It has to
 * stand outside of the bar, whose blurred background would hold a fixed overlay inside.
 */
export function KillerPicker({
  value,
  killers,
  gameLocale,
  onChange,
  onClose,
}: {
  value: string | undefined;
  /** Those with sheets, and `NO_KILLER` if there are sheets for it. */
  killers: readonly string[];
  gameLocale: string;
  onChange: (killer: string | undefined) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  // A shared link may name a Killer whose sheets are gone.
  const options = value && !killers.includes(value) ? [...killers, value] : killers;

  const other = (next: string | undefined, text: string) => (
    <button
      type="button"
      aria-pressed={value === next}
      onClick={() => {
        onChange(next);
        onClose();
      }}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
        value === next ? SELECTED_TAB : `${NEUTRAL} hover:border-slate-500`
      }`}
    >
      {next ? <Shield className="h-4 w-4" aria-hidden="true" /> : <Skull className="h-4 w-4" aria-hidden="true" />}
      {text}
    </button>
  );
  const config: SlotPickerConfig = {
    title: t('gallery.filter.chooseKiller'),
    category: 'killer',
    role: 'killer',
    selectedSlug: value && value !== NO_KILLER ? value : null,
    allowClear: false,
    allowedSlugs: new Set(options),
    extra: (
      <div className="flex flex-wrap items-center gap-1.5">
        {other(undefined, t('gallery.filter.allKillers'))}
        {options.includes(NO_KILLER) && other(NO_KILLER, t('gallery.commonRules'))}
      </div>
    ),
    onSelect: (next) => {
      if (next) onChange(next);
    },
  };
  return (
    <SlotPickerModal
      config={config}
      ruleset={null}
      gameLocale={gameLocale}
      hideBanned={false}
      onToggleHideBanned={ignore}
      onClose={onClose}
    />
  );
}
