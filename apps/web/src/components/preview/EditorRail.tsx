import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Eye, FilePenLine, SlidersHorizontal } from 'lucide-react';
import { useI18n } from '../../i18n';
import { usePreview } from './context';
import { DisplaySettings } from './DisplaySettings';
import { PlaceButton, PlaceTrail } from './PlaceNav';

export const RAIL_BUTTON =
  'inline-flex h-10 min-w-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-2 text-xs font-semibold transition sm:px-3';

/**
 * Where the author is and how the page is shown, the only row of the editor that stays in view above.
 * It sticks below the site's header, which has a second row on phones; `--editor-top` starts below it.
 */
export function EditorRail({ children }: { /** Buttons of the page around the editor. */ children?: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n();
  const { search } = usePreview();
  const player = search.mode === 'player';
  return (
    <div
      role="group"
      aria-label={t('studio.rail')}
      // Above the bar of the draft, which the display settings may reach on a low screen.
      className="sticky top-[5.75rem] z-[35] flex h-11 items-center gap-1 rounded-xl border border-slate-800 bg-[#111623]/95 px-px shadow-lg shadow-black/30 backdrop-blur-md sm:top-[3.75rem] sm:gap-2"
    >
      {player ? (
        <p className="flex min-w-0 flex-1 items-center gap-2 px-3 text-xs font-bold text-slate-100">
          <Eye className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
          <span className="truncate">{t('studio.mode.player')}</span>
        </p>
      ) : (
        <>
          <PlaceButton />
          <PlaceTrail className="hidden flex-1 px-3 lg:flex" />
          <DisplayButton />
        </>
      )}
      {children}
      <ModeButton />
    </div>
  );
}

/** Turns to the player view and back. */
function ModeButton(): React.JSX.Element {
  const { t } = useI18n();
  const { search, go, editing } = usePreview();
  const player = search.mode === 'player';
  const author = t(editing ? 'studio.mode.edit' : 'studio.mode.author');
  // Named after the view that it turns on; while that is on, also after where it leads back to.
  const name = player ? t('studio.mode.back', { mode: author }) : t('studio.mode.player');
  const Icon = player ? FilePenLine : Eye;
  return (
    <button
      type="button"
      aria-pressed={player}
      aria-label={name}
      title={name}
      onClick={() => go.open({ mode: player ? undefined : 'player' })}
      className={`${RAIL_BUTTON} border-sky-500/50 bg-sky-950/40 text-sky-200 hover:bg-sky-900/50`}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {player ? (
        <span>{author}</span>
      ) : (
        <>
          <span className="lg:hidden">{t('studio.mode.playerShort')}</span>
          <span className="hidden lg:inline">{t('studio.mode.player')}</span>
        </>
      )}
    </button>
  );
}

/** The display settings, over the page so that their effect shows while they are changed. */
function DisplayButton(): React.JSX.Element {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    // Tab leads on to the page, which the panel would cover. Only a new focus counts, not a lost one: Safari
    // does not focus a button that is clicked, but may focus something around it.
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node;
      if (root.current && !root.current.contains(target) && !target.contains(root.current)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // Before the rail sticks it may be low on the screen, with no room below it.
  useLayoutEffect(() => {
    if (open) panel.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  return (
    <div ref={root} className="shrink-0">
      <button
        ref={button}
        type="button"
        aria-label={t('studio.display.open')}
        title={t('studio.display.open')}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((current) => !current)}
        className={`${RAIL_BUTTON} ${open ? 'border-sky-500 bg-sky-600/30 text-sky-50' : 'border-slate-700 bg-slate-800/70 text-slate-200 hover:border-slate-500'}`}
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
        <span className="hidden sm:inline">{t('studio.display.short')}</span>
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          // As wide as the rail at most, and no lower than the site's navigation.
          className="absolute right-0 top-full mt-1.5 max-h-[calc(100dvh-var(--editor-top)-5.5rem-env(safe-area-inset-bottom))] w-80 max-w-full scroll-mb-3 lg:scroll-mb-20 overflow-y-auto overscroll-contain rounded-xl border border-slate-700 bg-[#0f1420] p-3 shadow-2xl shadow-black/80"
        >
          <DisplaySettings />
        </div>
      )}
    </div>
  );
}
