import React, { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_SHEET_DISPLAY,
  renderBuildSheetPng,
  SHEET_DISPLAY_RANGES,
  type BuildSheetDisplayOptions,
  type RenderBuildSheetOptions,
  type SheetDisplayToggle,
} from '@rbd/sheet';
import { Download, Loader2, RotateCcw, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { loadBrandImages } from '../lib/brandImages';
import { downloadBlob } from '../lib/buildState';
import { useApp } from '../lib/context';
import { loadGameIcon } from '../lib/gameIcons';
import { loadSheetDisplay, saveSheetDisplay } from '../lib/sheetDisplay';
import { useDialog } from '../lib/useDialog';
import { RangeSlider } from './RangeSlider';

/** Lets a slider move on before the next image is generated. */
const RENDER_DELAY_MS = 80;

export interface ExportSheetDialogProps {
  /** Must keep its identity while nothing changes: every new object generates a new image. */
  sheet: Omit<RenderBuildSheetOptions, 'display' | 'loadIcon' | 'loadBrandImages'>;
  /** Lets the title be written here, where it shows. The page still puts it in `sheet`. */
  title?: { value: string; onChange: (value: string) => void };
  onClose: () => void;
}

interface Preview {
  url: string;
  blob: Blob;
  filename: string;
  /** What the image was generated from, to tell whether it is still up to date. */
  sheet: ExportSheetDialogProps['sheet'];
  display: BuildSheetDisplayOptions;
}

/** Shows the Build Sheet PNG exactly as it will be downloaded, next to its display settings. */
export function ExportSheetDialog({ sheet, title, onClose }: ExportSheetDialogProps): React.JSX.Element {
  const { t } = useI18n();
  const { showToast } = useApp();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [display, setDisplay] = useState(loadSheetDisplay);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState(false);

  useDialog(panelRef, true, onClose);

  const { build } = sheet;
  const hasNickname = [
    ...('killer' in build ? [build.killer] : []),
    ...('survivor' in build ? [build.survivor] : []),
    ...('survivors' in build ? build.survivors : []),
  ].some((player) => player.playerLabel?.trim());

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const { blob, filename } = await renderBuildSheetPng({
          ...sheet,
          display,
          loadIcon: loadGameIcon,
          loadBrandImages,
        });
        if (cancelled) return;
        setPreview({ url: URL.createObjectURL(blob), blob, filename, sheet, display });
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      }
    }, RENDER_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sheet, display]);

  const previewUrl = preview?.url;
  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const isCurrent = preview !== null && preview.sheet === sheet && preview.display === display;

  const change = (patch: Partial<BuildSheetDisplayOptions>) => {
    const next = { ...display, ...patch };
    setDisplay(next);
    saveSheetDisplay(next);
  };

  const download = () => {
    if (!preview) return;
    downloadBlob(preview.blob, preview.filename);
    showToast(t('crafter.actions.exported', { file: preview.filename }), 'success');
    onClose();
  };

  const renderToggle = (key: SheetDisplayToggle, label: string) => (
    <label className="flex cursor-pointer sm:col-start-1 items-center gap-2.5 text-xs font-semibold text-slate-200">
      <input
        type="checkbox"
        checked={display[key]}
        onChange={(e) => change({ [key]: e.target.checked })}
        className="h-4 w-4 cursor-pointer"
      />
      {label}
    </label>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-xs md:items-center md:p-6"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('crafter.export.heading')}
        tabIndex={-1}
        className="flex max-h-[94dvh] w-full max-w-6xl flex-col overflow-hidden rounded-t-2xl border border-slate-700/80 bg-[#0f1420] shadow-2xl shadow-black/80 outline-none md:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <h2 className="text-sm font-bold tracking-tight text-slate-100 sm:text-base">
            {t('crafter.export.heading')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {title && (
          <label className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-3 sm:px-5">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t('crafter.buildTitle')}
            </span>
            <input
              type="text"
              value={title.value}
              onChange={(e) => title.onChange(e.target.value)}
              placeholder={t('crafter.buildTitlePlaceholder')}
              className="min-w-0 flex-1 basis-56 rounded-xl border border-slate-700/90 bg-[#0b0f19] px-3 py-2 text-sm text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none"
            />
          </label>
        )}

        {/* A fixed share of the window, so that a taller image doesn't move the settings. */}
        <div className="flex h-[52dvh] min-h-0 items-center justify-center bg-[#05070c] p-3 sm:p-4">
          {failed ? (
            <p role="alert" className="text-sm text-rose-300">
              {t('crafter.actions.exportFailed')}
            </p>
          ) : preview ? (
            <img
              src={preview.url}
              alt={t('crafter.export.preview')}
              // Dropping it back onto the page would import it.
              draggable={false}
              className="max-h-full max-w-full rounded-md"
            />
          ) : (
            <Loader2 aria-hidden className="h-6 w-6 animate-spin text-slate-500" />
          )}
        </div>

        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-5 md:flex-row md:items-end md:justify-between">
          <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {renderToggle('showPerkNames', t('crafter.export.perkNames'))}
            <RangeSlider
              label={t('crafter.export.perkIconSize')}
              value={display.perkIconScale}
              range={SHEET_DISPLAY_RANGES.perkIconScale}
              unit="%"
              onChange={(perkIconScale) => change({ perkIconScale })}
            />
            {renderToggle('showEquipmentNames', t('crafter.export.equipmentNames'))}
            {(display.showPerkNames || display.showEquipmentNames) && (
              <RangeSlider
                label={t('crafter.export.nameFontSize')}
                value={display.nameFontSize}
                range={SHEET_DISPLAY_RANGES.nameFontSize}
                unit="px"
                onChange={(nameFontSize) => change({ nameFontSize })}
              />
            )}
            {hasNickname && (
              <>
                {renderToggle('showNicknames', t('crafter.export.nicknames'))}
                {display.showNicknames && (
                  <RangeSlider
                    label={t('crafter.export.nicknameFontSize')}
                    value={display.nicknameFontSize}
                    range={SHEET_DISPLAY_RANGES.nicknameFontSize}
                    unit="px"
                    onChange={(nicknameFontSize) => change({ nicknameFontSize })}
                  />
                )}
              </>
            )}
            {renderToggle('showImportHint', t('crafter.export.importHint'))}
          </div>

          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              onClick={() => change(DEFAULT_SHEET_DISPLAY)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-slate-500 sm:text-sm"
            >
              <RotateCcw className="h-4 w-4" />
              {t('crafter.export.resetDisplay')}
            </button>
            <button
              type="button"
              disabled={!isCurrent || failed}
              onClick={download}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-sky-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-600 disabled:opacity-60 sm:text-sm"
            >
              <Download className="h-4 w-4" />
              {t('crafter.export.download')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
