import React, { useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { Link } from '@tanstack/react-router';
import { Download, ExternalLink, History, Link2, MoreHorizontal, Pencil, Trash2, Wrench } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import type { AutoPublishExpectation } from '../../lib/autoPublish';
import { playerCount, type SheetState } from '../../lib/gallery';
import { getPlayer, type PlayerRef } from '../../lib/loadout';
import { relativeTime } from '../../lib/relativeTime';
import type { WatchBuild, WatchlistDetails } from '../../lib/types';
import { useBuildNames } from '../../lib/useBuildNames';
import { explainViolations, rulesOfCheck, type WatchRules } from '../../lib/useWatchRules';
import { actorName, buildName, PLAYER_LABEL_MAX, WATCH_TITLE_MAX } from '../../lib/watch';
import { ActionMenu } from '../ActionMenu';
import { BuildOverview } from '../BuildOverview';
import { Badge, Button, buttonClass, inputClass, Notice } from '../ui';
import { ViolationList } from '../ViolationList';
import { playerName } from './WatchBuildDiff';
import { BuildStateText, CardDate } from './WatchStatus';

/** Safari on iPhones zooms in on inputs with smaller text. */
const nameInputClass = `${inputClass} min-w-0 py-1.5 max-sm:text-base`;

export function WatchBuildCard({
  listId,
  build: watched,
  target,
  rules: loadedRules,
  canEdit,
  busy = false,
  underKiller = false,
  sheet = 'unpublished',
  autoPublish = 'none',
  heading: Heading = 'h2',
  onReload,
  onHistory,
  onDownload,
  onDelete,
}: {
  listId: string;
  build: WatchBuild;
  target: WatchlistDetails['target'];
  rules: WatchRules | null;
  canEdit: boolean;
  /** Another action is running. */
  busy?: boolean;
  /** Headings above name the Killer and the side. Otherwise the card does. */
  underKiller?: boolean;
  /** Whether the public gallery has the build, and as it is now. */
  sheet?: SheetState;
  /** What saving the names does to the gallery. */
  autoPublish?: AutoPublishExpectation;
  heading?: React.ElementType;
  onReload: () => Promise<void>;
  onHistory: () => void;
  onDownload: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { gameLocale } = useApp();
  const formId = useId();
  const names = useBuildNames(listId, autoPublish, onReload);
  const { editing } = names;
  // While names are edited, the card stays with the build that they are typed over.
  const shown = editing?.base ?? watched;
  const { build } = shown;
  const broken = shown.status === 'invalid';
  const synced = watched.externalId !== null;
  // A sync would overwrite the names, so those builds are edited at their source.
  const canRename = canEdit && !synced;
  const name = buildName(shown, t, gameLocale);
  const rules = rulesOfCheck(loadedRules, target, shown.checkedVersionKey);
  const violations = useMemo(() => explainViolations(shown, rules, gameLocale), [shown, rules, gameLocale]);

  const startEditing = useRef(names.start);
  startEditing.current = names.start;
  const editName = useCallback((player: PlayerRef) => startEditing.current(watched, player.survivorIndex ?? 0), [watched]);
  // The input that had the focus is gone afterwards.
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const isEditing = editing !== null;
  useEffect(() => {
    if (wasEditing.current && !isEditing) editButton.current?.focus({ preventScroll: true });
    wasEditing.current = isEditing;
  }, [isEditing]);
  /** What the other version calls whatever the person typed something else for. */
  const theirs = !editing?.isNewer
    ? []
    : [
        ...(editing.changes.title !== undefined && editing.changes.title !== shown.title
          ? [`${t('watch.build.title')}: ${shown.title || t('common.none')}`]
          : []),
        ...Object.entries(editing.changes.labels).flatMap(([index, label]) => {
          const player: PlayerRef = { role: 'survivor', survivorIndex: Number(index) };
          const current = getPlayer(build, player)?.playerLabel ?? '';
          return label === current ? [] : [`${playerName(t, player)}: ${current || t('common.none')}`];
        }),
      ];
  const onInputKeyDown = (e: React.KeyboardEvent) => {
    // An input method takes Escape for itself.
    if (e.key !== 'Escape' || e.nativeEvent.isComposing || names.busy) return;
    e.preventDefault();
    names.cancel();
  };
  const nameField = (index: number) => {
    const player = playerName(t, { role: 'survivor', survivorIndex: index });
    return (
      <input
        form={formId}
        maxLength={PLAYER_LABEL_MAX}
        autoComplete="off"
        autoFocus={editing?.focus === index}
        value={editing?.changes.labels[index] ?? getPlayer(build, { role: 'survivor', survivorIndex: index })?.playerLabel ?? ''}
        disabled={names.busy}
        aria-label={`${player}: ${t('crafter.survivor.playerLabelPlaceholder')}`}
        placeholder={t('crafter.survivor.playerLabelPlaceholder')}
        onChange={(e) => names.setLabel(index, e.target.value)}
        onKeyDown={onInputKeyDown}
        className={nameInputClass}
      />
    );
  };

  const isFix = broken && canEdit;

  return (
    // "Show more" moves the focus here.
    <article
      tabIndex={-1}
      data-players={playerCount(build)}
      className={`flex min-w-0 flex-col gap-2 rounded-xl border bg-[#0b0f19] p-2.5 ${broken ? 'border-rose-500/40' : 'border-slate-800'}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Heading className={shown.title && !editing ? 'wrap-anywhere min-w-0 text-sm font-bold text-slate-100' : 'sr-only'}>
          {canRename && !editing ? (
            // A shortcut for the button beside it, which the keyboard reaches.
            <span className="cursor-text hover:text-sky-200" onClick={() => names.start(watched, 'title')}>
              {name}
            </span>
          ) : (
            name
          )}
        </Heading>
        {editing && (
          <form
            id={formId}
            className="flex min-w-0 basis-full flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void names.save();
            }}
          >
            <span className="min-w-0 flex-[1_1_12rem]">
              <input
                maxLength={WATCH_TITLE_MAX}
                autoComplete="off"
                autoFocus={editing.focus === 'title'}
                value={editing.changes.title ?? shown.title}
                disabled={names.busy}
                aria-label={t('watch.build.title')}
                placeholder={t('watch.build.title')}
                onChange={(e) => names.setTitle(e.target.value)}
                onKeyDown={onInputKeyDown}
                className={nameInputClass}
              />
            </span>
            <Button type="submit" tone="primary" busy={names.busy}>
              {t('common.save')}
            </Button>
            <Button disabled={names.busy} onClick={names.cancel}>
              {t('common.cancel')}
            </Button>
            {autoPublish === 'will_update' && (
              <p className="basis-full text-xs text-amber-200">
                {t('watch.auto.names')}
                {sheet === 'changed' && ` ${t('watch.auto.edit.pending')}`}
              </p>
            )}
          </form>
        )}
        <CardDate at={watched.updatedAt} />
        <BuildStateText status={shown.status} count={shown.violationCount} />
        {synced && (
          <Badge>
            <Link2 className="h-3 w-3" aria-hidden="true" />
            {t('watch.build.synced')}
          </Badge>
        )}
        {sheet === 'changed' && (
          <Link to="/watch/$listId" params={{ listId }} search={{ tab: 'gallery' }} title={t('watch.names.changedNote')}>
            <Badge tone="warning">{t('watch.gallery.sheet.changed')}</Badge>
          </Link>
        )}
        {canRename && !editing && (
          <button
            ref={editButton}
            type="button"
            aria-label={`${t('watch.names.edit')}: ${name}`}
            title={t('watch.names.edit')}
            onClick={() => names.start(watched, 'title')}
            className="ml-auto flex h-8 w-8 shrink-0 self-center items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {editing?.isNewer && (
        <Notice
          tone="warning"
          title={t('watch.conflict.title', {
            name: actorName(shown.updatedBy) ?? t('watch.actor.deleted'),
            time: relativeTime(shown.updatedAt, locale),
          })}
        >
          <p>{t('watch.names.conflict')}</p>
          {theirs.length > 0 && <p className="wrap-anywhere">{t('watch.names.theirs', { names: theirs.join(' / ') })}</p>}
        </Notice>
      )}

      <BuildOverview
        title={name}
        build={build}
        violations={violations}
        view="icons"
        gameLocale={gameLocale}
        underKiller={underKiller}
        nameField={editing ? nameField : undefined}
        onEditName={canRename && !editing ? editName : undefined}
      />

      {violations.length > 0 && <ViolationList build={build} violations={violations} rules={rules} gameLocale={gameLocale} />}

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
        <details className="text-xs text-slate-400 open:basis-full">
          <summary className="w-fit cursor-pointer py-1 hover:text-slate-200">{t('watch.build.details')}</summary>
          <p className="wrap-anywhere pt-1">
            {t('watch.build.updatedBy', { name: actorName(watched.updatedBy) ?? t('watch.actor.deleted') })} ·{' '}
            {t('watch.build.revision', { revision: watched.revision })}
            {synced && (
              <>
                {' · '}
                {t('watch.build.externalId')} <span className="font-mono">{watched.externalId}</span>
              </>
            )}
          </p>
        </details>
        {/* As wide as the list of further actions needs. */}
        <div className="relative ml-auto flex min-w-56 items-center justify-end gap-2">
          {!synced ? (
            <Link to="/" search={{ watch: listId, build: watched.id }} className={buttonClass(isFix ? 'primary' : 'plain')}>
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              {t(isFix ? 'watch.fix.action' : 'watch.build.open')}
            </Link>
          ) : watched.externalUrl ? (
            <a href={watched.externalUrl} target="_blank" rel="noopener noreferrer" className={buttonClass('plain')}>
              {t('watch.build.openSource')}
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : (
            <span className="text-xs text-slate-400">{t('watch.build.managedByApi')}</span>
          )}
          <ActionMenu
            label={t('watch.more')}
            icon={MoreHorizontal}
            items={[
              { key: 'history', label: t('watch.history.action'), icon: History, onSelect: onHistory },
              { key: 'png', label: t('watch.build.downloadPng'), icon: Download, onSelect: onDownload },
              {
                key: 'delete',
                label: t('watch.build.delete'),
                icon: Trash2,
                danger: true,
                disabled: synced || !canEdit || busy || names.busy,
                hint: synced ? t('watch.build.managedByApi') : undefined,
                onSelect: onDelete,
              },
            ]}
          />
        </div>
      </div>
    </article>
  );
}
