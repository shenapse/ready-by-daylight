import React, { useCallback, useState } from 'react';
import { ChevronDown, Shield, Skull } from 'lucide-react';
import { useI18n } from '../../i18n';
import { killerName, NO_KILLER } from '../../lib/gallery';
import { EntityIcon } from '../EntityIcon';
import { SlotPickerModal, type SlotPickerConfig } from '../SlotPickerModal';
import { SELECTED_TAB } from '../ui';

const ignore = () => undefined;

/** Narrows the gallery to one Killer, chosen by face or name as in the Crafter, or to the common rules. */
export function KillerFilter({
  value,
  killers,
  gameLocale,
  onChange,
}: {
  value: string | undefined;
  /** Those with sheets, and `NO_KILLER` if there are sheets for it. */
  killers: readonly string[];
  gameLocale: string;
  onChange: (killer: string | undefined) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  // A shared link may name a Killer whose sheets are gone.
  const options = value && !killers.includes(value) ? [...killers, value] : killers;
  const slug = value === NO_KILLER ? null : (value ?? null);
  const label = !value ? t('gallery.filter.allKillers') : slug ? killerName(slug, gameLocale) : t('gallery.commonRules');

  const other = (next: string | undefined, text: string) => (
    <button
      type="button"
      aria-pressed={value === next}
      onClick={() => {
        onChange(next);
        close();
      }}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
        value === next ? SELECTED_TAB : 'border-slate-700 bg-[#0b0f19] text-slate-200 hover:border-slate-500'
      }`}
    >
      {next ? <Shield className="h-4 w-4" aria-hidden="true" /> : <Skull className="h-4 w-4" aria-hidden="true" />}
      {text}
    </button>
  );
  const config: SlotPickerConfig | null = isOpen
    ? {
        title: t('gallery.filter.chooseKiller'),
        category: 'killer',
        role: 'killer',
        selectedSlug: slug,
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
      }
    : null;

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`${t('gallery.filter.killer')}: ${label}`}
        onClick={() => setIsOpen(true)}
        className={`inline-flex h-10 min-w-0 max-w-full items-center gap-2 rounded-xl border px-2.5 text-xs font-semibold transition ${
          value ? SELECTED_TAB : 'border-slate-700 bg-[#0b0f19] text-slate-200 hover:border-slate-500'
        }`}
      >
        {slug ? (
          <EntityIcon category="killer" slug={slug} role="killer" alt="" className="h-7 w-7 shrink-0 rounded-md" />
        ) : value ? (
          <Shield className="h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <Skull className="h-4 w-4 shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">{label}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
      </button>
      <SlotPickerModal
        config={config}
        ruleset={null}
        gameLocale={gameLocale}
        hideBanned={false}
        onToggleHideBanned={ignore}
        onClose={close}
      />
    </>
  );
}
