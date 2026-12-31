import React, { useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { Link } from '@tanstack/react-router';
import { Archive, CalendarClock, Download, ExternalLink, Flame, FolderKanban, Settings2, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { deleteEphemeralEvent, eventDumpUrl, isStaleSettings, updateEphemeralEventSettings } from '../lib/api';
import { useApp } from '../lib/context';
import { fromLocalInput, toLocalInput } from '../lib/rulesetSettings';
import type { EphemeralEventItem } from '../lib/types';
import { useAction } from '../lib/useAction';
import { useSettingsEdit } from '../lib/useSettingsEdit';
import { DumpLinks } from './DumpLinks';
import { PublicationSettings } from './PublicationSettings';
import { EventHotfixDialog } from './Hotfix';
import { HotfixSummary } from './HotfixRulings';
import { SettingsChangedNotice } from './SettingsChangedNotice';
import { ShareLinkButton } from './ShareLinkButton';
import { Badge, Button, buttonClass, inputClass } from './ui';

const DAY_MS = 24 * 60 * 60_000;

/**
 * One published temporary event: links, settings, export, hotfix, ending and deletion. `children` holds what
 * updates its files, which differs between direct uploads and projects.
 */
export function TemporaryEventCard({
  event,
  maxDurationDays,
  showProjectLink = false,
  canWrite,
  onChanged,
  children,
}: {
  event: EphemeralEventItem;
  maxDurationDays: number;
  showProjectLink?: boolean;
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { gameLocale } = useApp();
  const { busy, run } = useAction();
  const [hotfixOpen, setHotfixOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const title = resolveLocalizedText(event.name, gameLocale) || event.id;
  const archived = event.effectiveStatus === 'archived';
  const hidden = event.moderationStatus === 'hidden';
  const ended = Date.now() >= event.endsAt;
  const shareTarget = { kind: 'event', eventId: event.id } as const;
  const date = (at: number) => new Date(at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-slate-100">{title}</span>
            <Badge tone={archived ? 'warning' : 'good'}>
              {archived ? t('explorer.status.archived') : t('organizer.lifecycle.activeBadge')}
            </Badge>
            <span className="text-xs text-slate-400">{t('events.revision', { revision: event.revision })}</span>
            {hidden && <Badge tone="bad">{t('events.manager.hidden')}</Badge>}
            {event.hotfix && (
              <Badge tone="warning">
                <Flame className="h-3 w-3" />
                {t('hotfix.live')}
              </Badge>
            )}
          </div>
          <p className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1">
              <CalendarClock className="h-3 w-3" />
              {t('events.manager.endsAt', { date: date(event.endsAt) })}
            </span>
            <span>{t('events.manager.purgeAt', { date: date(event.purgeAt) })}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <ShareLinkButton target={shareTarget} destination="rules" />
          <ShareLinkButton target={shareTarget} destination="craft" />
          <Link to="/e/$eventId" params={{ eventId: event.id }} className={buttonClass('info')}>
            <ExternalLink className="h-3.5 w-3.5" />
            {t('events.manager.open')}
          </Link>
        </div>
      </div>

      {hidden && event.moderationReason && <p className="text-xs text-rose-200">{event.moderationReason}</p>}
      {event.hotfix && (
        <div className="rounded-lg border border-amber-500/35 bg-amber-950/20 p-2.5 text-amber-100">
          <HotfixSummary hotfix={event.hotfix} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2.5">
        {children}
        {showProjectLink && event.projectId && (
          <Link to="/workspace/$projectId" params={{ projectId: event.projectId }} className={buttonClass('info')}>
            <FolderKanban className="h-3.5 w-3.5" />
            {t('events.manager.openProject')}
          </Link>
        )}
        {!archived && !hidden && (
          <Button tone="attention" icon={Flame} disabled={!canWrite} onClick={() => setHotfixOpen(true)}>
            {t('hotfix.event.open')}
          </Button>
        )}
        {!hidden && (
          <Button icon={Settings2} aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>
            {t('events.manager.settings')}
          </Button>
        )}
        {!hidden && (
          <Button icon={Download} aria-expanded={exportOpen} onClick={() => setExportOpen((open) => !open)}>
            {t('events.manager.export')}
          </Button>
        )}
        {!hidden && !ended && (
          <Button
            icon={Archive}
            busy={busy === 'archive'}
            disabled={busy !== null || (!canWrite && event.archivedAt !== null)}
            onClick={() =>
              void run(
                'archive',
                async () => {
                  await updateEphemeralEventSettings(event.id, {
                    archived: event.archivedAt === null,
                    expectedSettingsVersion: event.settingsVersion,
                  });
                  await onChanged();
                },
                {
                  success: t(event.archivedAt === null ? 'events.manager.archivedDone' : 'events.manager.unarchivedDone'),
                  onError: (error) => {
                    if (isStaleSettings(error)) void onChanged();
                  },
                },
              )
            }
          >
            {event.archivedAt === null ? t('events.manager.archiveNow') : t('events.manager.unarchive')}
          </Button>
        )}
        <span className="ml-auto">
          <Button
            tone="danger"
            icon={Trash2}
            busy={busy === 'delete'}
            disabled={busy !== null}
            onClick={() => {
              if (!window.confirm(t('events.manager.deleteConfirm'))) return;
              void run(
                'delete',
                async () => {
                  await deleteEphemeralEvent(event.id);
                  await onChanged();
                },
                { success: t('events.manager.deleted') },
              );
            }}
          >
            {t('events.manager.deleteNow')}
          </Button>
        </span>
      </div>

      {settingsOpen && !hidden && (
        <EventSettings
          event={event}
          maxEndsAt={event.createdAt + maxDurationDays * DAY_MS}
          onSaved={async () => {
            setSettingsOpen(false);
            await onChanged();
          }}
          onConflict={onChanged}
        />
      )}
      {exportOpen && !hidden && (
        <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#111623] p-3">
          <p className="text-xs text-slate-400">{t('events.manager.exportNote')}</p>
          <DumpLinks href={(format) => eventDumpUrl(event.id, format, gameLocale)} />
        </div>
      )}
      {hotfixOpen && (
        <EventHotfixDialog event={event} onDone={onChanged} onClose={() => setHotfixOpen(false)} />
      )}
    </div>
  );
}

function EventSettings({
  event,
  maxEndsAt,
  onSaved,
  onConflict,
}: {
  event: EphemeralEventItem;
  maxEndsAt: number;
  onSaved: () => Promise<void>;
  /** The event was changed elsewhere: reads it again. */
  onConflict: () => Promise<void> | void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { busy, run } = useAction();
  // Only what changed is sent: withdrawing something works even without the publishing requirements.
  const { shown, patch, isChanged, seen, change, discard } = useSettingsEdit(event);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          'save',
          async () => {
            await updateEphemeralEventSettings(event.id, { ...patch, expectedSettingsVersion: event.settingsVersion });
            await onSaved();
          },
          {
            success: t('events.manager.settingsSaved'),
            onError: (error) => {
              if (isStaleSettings(error)) void onConflict();
            },
          },
        );
      }}
      className="space-y-2.5 rounded-xl border border-slate-800 bg-[#111623] p-3 text-xs text-slate-200"
    >
      <fieldset disabled={busy !== null} className="min-w-0 space-y-2.5 disabled:opacity-60">
        <label className="block font-semibold text-slate-400">
          {t('events.manager.endLabel')}
          <input
            type="datetime-local"
            required
            value={toLocalInput(shown!.endsAt)}
            max={toLocalInput(maxEndsAt)}
            onChange={(e) => change({ endsAt: fromLocalInput(e.target.value, event.endsAt) })}
            className={`mt-1 block sm:max-w-xs ${inputClass}`}
          />
        </label>
        <PublicationSettings value={shown!.visibility} onChange={(visibility) => change({ visibility })} />
      </fieldset>
      <SettingsChangedNotice seen={seen} live={event} shown={shown} onDiscard={discard} />
      <Button type="submit" tone="primary" busy={busy !== null} disabled={!isChanged}>
        {t('common.save')}
      </Button>
    </form>
  );
}
