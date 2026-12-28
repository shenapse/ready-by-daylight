import React, { useRef, useState } from 'react';
import { getCatalog } from '@rbd/catalog';
import { validateBuild } from '@rbd/core';
import { readBuildSheetFromBlob } from '@rbd/sheet';
import { Link, useNavigate } from '@tanstack/react-router';
import { CheckCircle2, FileImage, Upload, Wrench } from 'lucide-react';
import { useI18n } from '../../i18n';
import { addWatchBuilds, buildToReconcile, deleteWatchBuild } from '../../lib/api';
import { galleryDeletionNotes } from '../../lib/gallery';
import { buildBalancingContext, localizeViolation } from '../../lib/buildState';
import { useApp } from '../../lib/context';
import type { WatchBuild, WatchlistDetails } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { useFileDrop } from '../../lib/useFileDrop';
import { useWatchRules } from '../../lib/useWatchRules';
import { readSheets, type SheetImport, suggestBuildTitle, targetName } from '../../lib/watch';
import { useConfirm } from '../ConfirmDialog';
import { DropOverlay } from '../DropOverlay';
import { ExportSheetDialog, type ExportSheetDialogProps } from '../ExportSheetDialog';
import { Button, buttonClass, Loading, Notice, SELECTED_SEGMENT, StateText } from '../ui';
import { WatchBuildCard } from './WatchBuildCard';
import { WatchHistoryDialog } from './WatchHistoryDialog';

const PAGE_SIZE = 50;

export function WatchBuildsTab({
  details,
  canEdit,
  violationsOnly,
  onOpenCrafter,
  onReload,
}: {
  details: WatchlistDetails;
  canEdit: boolean;
  violationsOnly: boolean;
  onOpenCrafter: () => void;
  onReload: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const { watchlist, target, builds, limits } = details;
  const rules = useWatchRules(builds.length > 0 ? target.path : null, target.versionKey);
  const input = useRef<HTMLInputElement>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [imported, setImported] = useState<(Omit<SheetImport, 'builds'> & { added: number }) | null>(null);
  const [history, setHistory] = useState<WatchBuild | null>(null);
  const [sheet, setSheet] = useState<ExportSheetDialogProps['sheet'] | null>(null);

  const importFiles = (files: File[]) => {
    if (busy !== null || files.length === 0) return;
    void run('import', async () => {
      setImported(null);
      setProgress({ done: 0, total: files.length });
      try {
        const { builds: added, ...rest } = await readSheets(files, {
          read: (index) => readBuildSheetFromBlob(files[index]!),
          existing: builds,
          capacity: Math.max(0, limits.builds - builds.length),
          path: target.path,
          titleFor: (build) => suggestBuildTitle(build, t, gameLocale),
          onProgress: (done) => setProgress({ done, total: files.length }),
        });
        if (added.length > 0) {
          await addWatchBuilds(watchlist.id, added);
          await onReload();
        }
        setImported({ ...rest, added: added.length });
      } finally {
        setProgress(null);
      }
    });
  };
  // Builds cannot be added once the rules are gone; the ones there can still be removed.
  const canAdd = canEdit && target.available;
  const dragging = useFileDrop(importFiles, canAdd);

  const remove = async (build: WatchBuild) => {
    const confirmed = await confirm({
      title: t('watch.build.deleteConfirm', { name: build.title }),
      body: [
        t('watch.build.deleteNote'),
        ...galleryDeletionNotes(details, build.id).map((key) => t(key)),
      ].join(' '),
      confirm: t('watch.build.delete'),
      danger: true,
    });
    if (!confirmed) return;
    await run(
      `delete:${build.id}`,
      async () => {
        await deleteWatchBuild(watchlist.id, build.id, build.revision);
        await onReload();
      },
      {
        success: t('watch.build.deleted'),
        onError: (error) => {
          if (buildToReconcile(error)) void onReload();
        },
      },
    );
  };

  const download = ({ build, title }: WatchBuild) => {
    const ruleset = rules?.ruleset ?? null;
    const validation = validateBuild(build, ruleset, getCatalog(), { locale: gameLocale });
    const { violations } = validation;
    setSheet({
      build,
      title,
      locale: gameLocale,
      balancing: rules && buildBalancingContext(rules.selection, ruleset, gameLocale, t),
      validation,
      compliance:
        violations.length > 0
          ? {
              status: 'violations',
              violationCount: violations.length,
              summaryMessages: violations.slice(0, 4).map((violation) => localizeViolation(t, violation)),
            }
          : { status: ruleset ? 'compliant' : 'unrestricted', violationCount: 0 },
      catalog: getCatalog(),
    });
  };

  const shown = violationsOnly ? builds.filter(({ status }) => status === 'invalid') : builds;
  const filters = [
    { only: false, label: t('watch.builds.all', { count: builds.length }) },
    { only: true, label: t('watch.builds.violations', { count: watchlist.invalidBuilds }) },
  ];
  const importButton = (
    <Button tone="info" icon={Upload} busy={busy === 'import'} disabled={!canAdd} onClick={() => input.current?.click()}>
      {t(builds.length === 0 ? 'watch.import.choose' : 'watch.import.action')}
    </Button>
  );

  return (
    <div className="space-y-3">
      {dragging && <DropOverlay title={t('watch.import.drop')} hint={t('watch.import.dropHint')} />}
      <input
        ref={input}
        type="file"
        accept="image/png"
        multiple
        className="hidden"
        aria-label={t('watch.import.action')}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          importFiles(files);
        }}
      />

      {builds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label={t('watch.builds.filter')} className="grid grid-cols-2 rounded-xl border border-slate-800 bg-[#090d16] p-1 max-sm:w-full sm:inline-flex">
            {filters.map(({ only, label }) => (
              <button
                key={String(only)}
                type="button"
                aria-pressed={violationsOnly === only}
                onClick={() =>
                  void navigate({
                    to: '/watch/$listId',
                    params: { listId: watchlist.id },
                    search: only ? { filter: 'violations' } : {},
                    replace: true,
                  })
                }
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  violationsOnly === only ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {target.available && importButton}
        </div>
      )}

      {progress && <Loading label={t('watch.import.progress', progress)} />}
      {imported && (
        <Notice
          tone={imported.skipped.length > 0 ? 'warning' : 'info'}
          title={t('watch.import.result', { added: imported.added, skipped: imported.skipped.length })}
        >
          {imported.skipped.length > 0 && (
            <ul className="space-y-0.5">
              {imported.skipped.map(({ file, reason }, index) => (
                <li key={index} className="wrap-anywhere">
                  <span className="font-mono">{file}</span>: {t(`watch.import.skipped.${reason}`)}
                </li>
              ))}
            </ul>
          )}
          {imported.hasOtherTarget && <p>{t('watch.import.otherTarget', { target: targetName(t, target, gameLocale) })}</p>}
          <button type="button" onClick={() => setImported(null)} className="underline opacity-80 hover:opacity-100">
            {t('common.close')}
          </button>
        </Notice>
      )}

      {builds.length === 0 && (
        <div className="space-y-3 rounded-2xl border-2 border-dashed border-slate-700 p-8 text-center">
          <FileImage className="mx-auto h-8 w-8 text-slate-500" aria-hidden="true" />
          <p className="text-sm font-semibold text-slate-200">{t('watch.import.emptyHint')}</p>
          <div className="flex flex-wrap justify-center gap-2">
            {importButton}
            {canEdit && target.available && (
              <Link to="/" search={{}} onClick={onOpenCrafter} className={buttonClass('plain')}>
                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                {t('watch.import.crafter')}
              </Link>
            )}
          </div>
        </div>
      )}
      {builds.length > 0 && shown.length === 0 && (
        <StateText tone="good" icon={CheckCircle2}>
          {t('watch.builds.noViolations')}
        </StateText>
      )}
      {shown.length > 0 && (
        <ul className="space-y-2">
          {shown.slice(0, limit).map((build) => (
            <WatchBuildCard
              key={build.id}
              listId={watchlist.id}
              build={build}
              rules={rules}
              canEdit={canEdit && busy === null}
              onHistory={() => setHistory(build)}
              onDownload={() => download(build)}
              onDelete={() => void remove(build)}
            />
          ))}
        </ul>
      )}
      {shown.length > limit && <Button onClick={() => setLimit(limit + PAGE_SIZE)}>{t('watch.build.showMore', { count: shown.length - limit })}</Button>}

      {history && <WatchHistoryDialog listId={watchlist.id} build={history} onClose={() => setHistory(null)} />}
      {sheet && <ExportSheetDialog sheet={sheet} onClose={() => setSheet(null)} />}
    </div>
  );
}
