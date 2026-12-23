import React, { useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { Link } from '@tanstack/react-router';
import { Archive, CalendarClock, Check, ExternalLink, Flame, FolderKanban, Link2, Settings2, Trash2, Wrench } from 'lucide-react';
import { useI18n } from '../i18n';
import { deleteEphemeralEvent, updateEphemeralEventSettings } from '../lib/api';
import { useApp } from '../lib/context';
import type { EphemeralEventItem } from '../lib/types';
import { useAction } from '../lib/useAction';
import { EventHotfixDialog, HotfixSummary } from './Hotfix';
import { Badge, Button, buttonClass, inputClass } from './ui';

const DAY_MS = 24 * 60 * 60_000;

/** `YYYY-MM-DDTHH:mm` in the local time zone, for `datetime-local` fields. */
export function toLocalInput(timestamp: number): string {
  const d = new Date(timestamp);
  return new Date(timestamp - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/**
 * One published temporary event: links, settings, hotfix, ending and deletion. `children` holds what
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
  const { gameLocale, showToast } = useApp();
  const { busy, run } = useAction();
  const [copied, setCopied] = useState<string | null>(null);
  const [hotfixOpen, setHotfixOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const title = resolveLocalizedText(event.name, gameLocale) || event.id;
  const archived = event.effectiveStatus === 'archived';
  const hidden = event.moderationStatus === 'hidden';
  const ended = Date.now() >= event.endsAt;
  const path = `/e/${encodeURIComponent(event.id)}`;
  const date = (at: number) => new Date(at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });

  const copy = async (key: string, target: string) => {
    const url = `${window.location.origin}${target}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(key);
      showToast(t('explorer.share.copied'), 'success');
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      showToast(url, 'info');
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-slate-100">{title}</span>
            <Badge tone={archived ? 'warning' : 'good'}>
              {archived ? t('explorer.status.archived') : t('organizer.lifecycle.activeBadge')}
            </Badge>
            <span className="font-mono text-[11px] text-slate-400">rev-{event.revision}</span>
            {hidden && <Badge tone="bad">{t('events.manager.hidden')}</Badge>}
            {event.hotfix && (
              <Badge tone="bad">
                <Flame className="h-3 w-3" />
                {t('hotfix.live')}
              </Badge>
            )}
          </div>
          <p className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <CalendarClock className="h-3 w-3" />
              {t('events.manager.endsAt', { date: date(event.endsAt) })}
            </span>
            <span>{t('events.manager.purgeAt', { date: date(event.purgeAt) })}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button icon={copied === 'rules' ? Check : Link2} onClick={() => void copy('rules', path)}>
            {t('events.manager.copyRulesLink')}
          </Button>
          <Button icon={copied === 'craft' ? Check : Wrench} onClick={() => void copy('craft', `${path}/craft`)}>
            {t('events.manager.copyCrafterLink')}
          </Button>
          <Link to="/e/$eventId" params={{ eventId: event.id }} className={buttonClass('info')}>
            <ExternalLink className="h-3.5 w-3.5" />
            {t('events.manager.open')}
          </Link>
        </div>
      </div>

      {hidden && event.moderationReason && <p className="text-xs text-rose-200">{event.moderationReason}</p>}
      {event.hotfix && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-950/20 p-2.5 text-rose-100">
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
          <Button tone="danger" icon={Flame} disabled={!canWrite} onClick={() => setHotfixOpen(true)}>
            {t('hotfix.event.open')}
          </Button>
        )}
        {!hidden && (
          <Button icon={Settings2} aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>
            {t('events.manager.settings')}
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
                  await updateEphemeralEventSettings(event.id, { archived: event.archivedAt === null });
                  await onChanged();
                },
                {
                  success: t(event.archivedAt === null ? 'events.manager.archivedDone' : 'events.manager.unarchivedDone'),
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
          key={event.updatedAt}
          event={event}
          maxEndsAt={event.createdAt + maxDurationDays * DAY_MS}
          onSaved={async () => {
            setSettingsOpen(false);
            await onChanged();
          }}
        />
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
}: {
  event: EphemeralEventItem;
  maxEndsAt: number;
  onSaved: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const initialEnd = toLocalInput(event.endsAt);
  const initialHide = !event.visibility.showGroups;
  const [endsAt, setEndsAt] = useState(initialEnd);
  const [hideGroups, setHideGroups] = useState(initialHide);
  const [showNotes, setShowNotes] = useState(event.visibility.showNotesInCrafter);
  const [allowDownload, setAllowDownload] = useState(event.allowDataDownload);

  // Only what changed is sent: withdrawing something works even without the publishing requirements.
  const visibility = {
    ...(hideGroups !== initialHide && { showGroups: !hideGroups }),
    ...(showNotes !== event.visibility.showNotesInCrafter && { showNotesInCrafter: showNotes }),
  };
  const patch = {
    ...(endsAt !== initialEnd && { endsAt: new Date(endsAt).getTime() }),
    ...(Object.keys(visibility).length > 0 && { visibility }),
    ...(allowDownload !== event.allowDataDownload && { allowDataDownload: allowDownload }),
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          'save',
          async () => {
            await updateEphemeralEventSettings(event.id, patch);
            await onSaved();
          },
          { success: t('events.manager.settingsSaved') },
        );
      }}
      className="space-y-2.5 rounded-xl border border-slate-800 bg-[#111623] p-3 text-xs text-slate-200"
    >
      <label className="block font-semibold text-slate-400">
        {t('events.manager.endLabel')}
        <input
          type="datetime-local"
          required
          value={endsAt}
          max={toLocalInput(maxEndsAt)}
          onChange={(e) => setEndsAt(e.target.value)}
          className={`mt-1 block sm:max-w-xs ${inputClass}`}
        />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={hideGroups} onChange={(e) => setHideGroups(e.target.checked)} className="accent-violet-500" />
        {t('events.manager.hideGroups')}
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={showNotes} onChange={(e) => setShowNotes(e.target.checked)} className="accent-violet-500" />
        {t('organizer.visibility.showNotesInCrafter')}
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} className="accent-violet-500" />
        {t('organizer.visibility.allowDownload')}
      </label>
      <Button type="submit" tone="primary" busy={busy !== null} disabled={Object.keys(patch).length === 0}>
        {t('common.save')}
      </Button>
    </form>
  );
}
