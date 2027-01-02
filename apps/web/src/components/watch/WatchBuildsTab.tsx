import React, { useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { getCatalog } from '@rbd/catalog';
import { runtimeEnvironment, validateBuild } from '@rbd/core';
import { readBuildSheetFromBlob } from '@rbd/sheet';
import { Link, useNavigate } from '@tanstack/react-router';
import { CheckCircle2, FileImage, Upload, Wrench } from 'lucide-react';
import { useI18n } from '../../i18n';
import { addWatchBuilds, buildToReconcile, deleteWatchBuild } from '../../lib/api';
import { countSheets, galleryCandidates, galleryDeletionNotes, groupSheets, headingBlocks, type SheetState, takeGroups } from '../../lib/gallery';
import { buildBalancingContext, localizeViolation } from '../../lib/buildState';
import { addedNote, autoPublishFor, autoPublishForNew, mayPublish, pauseOf, pauseReason } from '../../lib/autoPublish';
import { useApp } from '../../lib/context';
import type { WatchBuild, WatchlistDetails } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { useFileDrop } from '../../lib/useFileDrop';
import { FIRST_ENTRIES, useGradual } from '../../lib/useGradual';
import { useWatchRules, type WatchRules } from '../../lib/useWatchRules';
import { buildName, readSheets, type SheetImport, suggestBuildTitle, targetName } from '../../lib/watch';
import { useConfirm } from '../ConfirmDialog';
import { DropOverlay } from '../DropOverlay';
import { ExportSheetDialog, type ExportSheetDialogProps } from '../ExportSheetDialog';
import { type CardPlace, KillerGroups } from '../KillerGroup';
import { Button, buttonClass, Loading, Notice, StateText } from '../ui';
import { AutoPublishOptOut } from './AutoPublish';
import { BuildFilter } from './BuildFilter';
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
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [imported, setImported] = useState<(Omit<SheetImport, 'builds'> & { added: number; galleryNote: string | null }) | null>(null);
  const [optOut, setOptOut] = useState(false);
  const autoPublish = autoPublishForNew(details);
  const pause = pauseOf(autoPublish);
  const showsNames = details.gallery?.settings.showPlayerNames ?? false;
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
        let galleryNote: string | null = null;
        if (added.length > 0) {
          if (autoPublish === 'will_update' && !optOut) {
            setProgress(null);
            const confirmed = await confirm({
              title: t('watch.auto.import.confirmTitle', { count: added.length }),
              body: `${t('watch.auto.import.willPublish')}${showsNames ? t('watch.auto.withNames') : ''}`,
              confirm: t('watch.auto.import.confirm', { count: added.length }),
            });
            if (!confirmed) return;
          }
          const { gallery } = await addWatchBuilds(watchlist.id, added, mayPublish(autoPublish, optOut));
          galleryNote = addedNote(t, gallery);
          setOptOut(false);
          await onReload();
        }
        setImported({ ...rest, added: added.length, galleryNote });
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
      title: t('watch.build.deleteConfirm', { name: buildName(build, t, gameLocale) }),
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
      environment: runtimeEnvironment(),
      compliance:
        violations.length > 0
          ? {
              status: 'violations',
              violationCount: violations.length,
              summaryMessages: violations.map((violation) => localizeViolation(t, violation)),
            }
          : { status: ruleset ? 'compliant' : 'unrestricted', violationCount: 0 },
      catalog: getCatalog(),
    });
  };

  const shown = useMemo(() => (violationsOnly ? builds.filter(({ status }) => status === 'invalid') : builds), [builds, violationsOnly]);
  const sheets = useMemo(
    () => new Map(galleryCandidates(details).flatMap(({ build, state, isLive }) => (isLive ? [[build.id, state] as const] : []))),
    [details],
  );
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
          <BuildFilter
            value={violationsOnly ? 'violations' : 'all'}
            options={[
              { value: 'all', label: t('watch.builds.all', { count: builds.length }) },
              { value: 'violations', label: t('watch.builds.violations', { count: watchlist.invalidBuilds }) },
            ]}
            onChange={(filter) =>
              void navigate({
                to: '/watch/$listId',
                params: { listId: watchlist.id },
                search: filter === 'violations' ? { filter } : {},
                replace: true,
              })
            }
          />
          {target.available && importButton}
        </div>
      )}

      {canAdd && autoPublish === 'will_update' && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {!optOut && (
            <p className="text-amber-200">
              {t('watch.auto.import.willPublish')}
              {showsNames && t('watch.auto.withNames')}
            </p>
          )}
          <AutoPublishOptOut label={t('watch.auto.optOut')} checked={optOut} disabled={busy !== null} onChange={setOptOut} />
        </div>
      )}
      {canAdd && pause && <p className="text-xs text-slate-400">{t('watch.auto.add.paused', { reason: pauseReason(t, pause) })}</p>}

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
          {imported.galleryNote && (
            <p>
              {imported.galleryNote}{' '}
              <Link to="/watch/$listId" params={{ listId: watchlist.id }} search={{ tab: 'gallery' }} className="font-semibold underline">
                {t('watch.auto.openGallery')}
              </Link>
            </p>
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
        <BuildList
          // Another filter starts anew at the first page.
          key={String(violationsOnly)}
          details={details}
          shown={shown}
          rules={rules}
          canEdit={canEdit}
          busy={busy !== null}
          sheets={sheets}
          onReload={onReload}
          onHistory={setHistory}
          onDownload={download}
          onDelete={(build) => void remove(build)}
        />
      )}

      {history && <WatchHistoryDialog listId={watchlist.id} build={history} onClose={() => setHistory(null)} />}
      {sheet && <ExportSheetDialog sheet={sheet} onClose={() => setSheet(null)} />}
    </div>
  );
}

/** Builds for the same Killer stand together. */
function BuildList({
  details,
  shown,
  rules,
  canEdit,
  busy,
  sheets,
  onReload,
  onHistory,
  onDownload,
  onDelete,
}: {
  /** All builds decide who gets a heading, so that a filter does not rearrange the page. */
  details: WatchlistDetails;
  shown: readonly WatchBuild[];
  rules: WatchRules | null;
  canEdit: boolean;
  busy: boolean;
  /** The builds in the public gallery, and whether visitors see them as they are now. */
  sheets: ReadonlyMap<string, SheetState>;
  onReload: () => Promise<void>;
  onHistory: (build: WatchBuild) => void;
  onDownload: (build: WatchBuild) => void;
  onDelete: (build: WatchBuild) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const { builds, target } = details;
  const [minimum, setMinimum] = useState(PAGE_SIZE);
  const list = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => groupSheets(shown, gameLocale), [shown, gameLocale]);
  const page = takeGroups(groups, minimum);
  const pageSize = page.reduce((sum, { sections }) => sum + countSheets(sections), 0);

  // The page added last starts with enough to focus and to fill the screen.
  const count = Math.max(useGradual(pageSize, ''), minimum - PAGE_SIZE + FIRST_ENTRIES);
  const rendered = new Set(page.flatMap(({ sections }) => sections.flatMap(({ sheets }) => sheets)).slice(0, count));

  const showMore = () => {
    flushSync(() => setMinimum(pageSize + PAGE_SIZE));
    list.current?.querySelectorAll('article')[pageSize]?.focus();
  };
  const renderCard = (build: WatchBuild, place: CardPlace) => (
    <WatchBuildCard
      key={build.id}
      listId={details.watchlist.id}
      build={build}
      target={target}
      rules={rules}
      canEdit={canEdit}
      busy={busy}
      sheet={sheets.get(build.id)}
      autoPublish={autoPublishFor(details, build.id)}
      onReload={onReload}
      {...place}
      onHistory={() => onHistory(build)}
      onDownload={() => onDownload(build)}
      onDelete={() => onDelete(build)}
    />
  );

  return (
    <div ref={list} className="space-y-4">
      <KillerGroups
        blocks={headingBlocks(page, builds)}
        gameLocale={gameLocale}
        surface="page"
        headings={['h2', 'h3', 'h4']}
        note={(members) => {
          const broken = members.filter(({ status }) => status === 'invalid').length;
          // Nothing new where every build listed is broken, as in the list of violations.
          return (
            broken > 0 &&
            broken < members.length && (
              <span className="ml-auto shrink-0 text-xs font-semibold text-rose-300">{t('gallery.count.folded', { count: broken })}</span>
            )
          );
        }}
      >
        {({ sheets }, place) => sheets.filter((build) => rendered.has(build)).map((build) => renderCard(build, place))}
      </KillerGroups>
      {shown.length > pageSize && <Button onClick={showMore}>{t('watch.build.showMore', { count: shown.length - pageSize })}</Button>}
    </div>
  );
}
