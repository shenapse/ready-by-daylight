import React, { useEffect, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { type ExportPolicy, exportPolicyOf } from '@rbd/core';
import { Eye, RefreshCw, Send } from 'lucide-react';
import { useI18n } from '../i18n';
import { ApiClientError, hotfixToResolve, publishProject, reviewProject, reviewToAcknowledge } from '../lib/api';
import { buildChangelogPayload } from '../lib/changelog';
import { useApp } from '../lib/context';
import { newEventVisibility } from '../lib/rulesetSettings';
import { shareUrl } from '../lib/shareLinks';
import type { HotfixResolution, ProjectDetail, ProjectReview, PublishTarget } from '../lib/types';
import { useAction } from '../lib/useAction';
import { useUnsavedInput } from '../lib/useUnsavedInput';
import { ChangelogEditor } from './ChangelogEditor';
import { Diagnostics } from './Diagnostics';
import { DocsLink } from './DocsLink';
import { HotfixResolutionChoice } from './Hotfix';
import { PublicationSettings } from './PublicationSettings';
import { PublicationReviewPanel, useReviewAcknowledgement } from './PublicationReview';
import { RulesetDiffView } from './RulesetDiffView';
import { Button, inputClass, Notice, Panel } from './ui';

/** The server's answers that mean "what you reviewed is no longer what is there". */
const STALE = new Set([
  'project_changed',
  'event_conflict',
  'publish_conflict',
  'source_invalid',
  'event_archived',
]);

/** Why the newest version cannot be published by hand, or `null`. */
export function publishBlocker(project: ProjectDetail): 'error' | 'github' | null {
  if (project.sourceErrorCode) return 'github';
  return project.sourceValid ? null : 'error';
}

export const defaultPublishTarget = (project: ProjectDetail): PublishTarget => {
  if (project.owner.kind === 'org') return { kind: 'ruleset' };
  const event = project.events.find((item) => item.effectiveStatus === 'active');
  return event ? { kind: 'event', eventId: event.id } : { kind: 'new_event' };
};

/** Reviews the newest version against its destination, then publishes exactly what was reviewed. */
export function ProjectPublishPanel({
  project,
  canPublish,
  target,
  onTarget,
  onProject,
  onReload,
}: {
  project: ProjectDetail;
  canPublish: boolean;
  target: PublishTarget;
  onTarget: (target: PublishTarget) => void;
  onProject: (project: ProjectDetail) => void;
  onReload: () => Promise<void>;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { gameLocale, showToast, refreshPublicRulesets } = useApp();
  const { busy, run } = useAction();
  const [reviewed, setReviewed] = useState<{ data: ProjectReview; target: string } | null>(null);
  const [resolution, setResolution] = useState<HotfixResolution | null>(null);
  const [versionTag, setVersionTag] = useState('');
  const [changelog, setChangelog] = useState<Record<string, string>>({});
  const [eventName, setEventName] = useState('');
  const [durationDays, setDurationDays] = useState(14);
  const [showGroups, setShowGroups] = useState(false);
  const [exportPolicy, setExportPolicy] = useState<ExportPolicy | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const hasInput = [versionTag, eventName, ...Object.values(changelog)].some((text) => text.trim() !== '');
  useUnsavedInput({ label: hasInput ? t('workspace.publish.heading') : null, parts: ['tab'] });

  const targetKey = target.kind === 'event' ? `event:${target.eventId}` : target.kind;
  const data = reviewed?.target === targetKey ? reviewed.data : null;
  const visibility = newEventVisibility(data?.visibility, { showGroups, exportPolicy });
  const outdated = data !== null && data.snapshotId !== project.source?.id;
  const { acknowledged, setAcknowledged, acknowledgement, ready } = useReviewAcknowledgement(data?.review);
  const blocker = publishBlocker(project);
  const activeEvents = project.events.filter((event) => event.effectiveStatus === 'active');
  const waitUntil = data?.nextUpdateAt ?? null;
  const waiting = waitUntil !== null && waitUntil > now;

  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waiting]);

  const review = (hotfixResolution: HotfixResolution | null = null) => {
    setResolution(hotfixResolution);
    return run(
      'review',
      async () => {
        const next = await reviewProject(project.id, { target, ...(hotfixResolution && { hotfixResolution }) });
        setNow(Date.now());
        setReviewed({ data: next, target: targetKey });
        if (next.snapshotId !== project.source?.id) await onReload();
      },
      {
        onError: (error) => {
          setReviewed(null);
          if (error instanceof ApiClientError && STALE.has(error.code)) void onReload();
        },
      },
    );
  };

  const publish = () => {
    if (!data) return;
    const changelogMd = buildChangelogPayload(changelog);
    void run(
      'publish',
      async () => {
        const result = await publishProject(project.id, {
          snapshotId: data.snapshotId,
          ...(acknowledgement && { acknowledgeNewlyAllowed: acknowledgement }),
          ...(data.hotfix && resolution && { hotfixResolution: resolution }),
          target:
            target.kind === 'ruleset'
              ? {
                  kind: 'ruleset',
                  expectedVersionId: data.expectedVersionId ?? null,
                  ...(versionTag.trim() && { versionTag: versionTag.trim() }),
                  ...(changelogMd && { changelogMd }),
                }
              : target.kind === 'event'
                ? { kind: 'event', eventId: target.eventId, expectedRevision: data.expectedRevision! }
                : {
                    kind: 'new_event',
                    durationDays,
                    visibility,
                    ...(eventName.trim() && { name: eventName.trim() }),
                  },
        });
        setReviewed(null);
        setResolution(null);
        setVersionTag('');
        setChangelog({});
        setEventName('');
        // The next event starts from its own files again.
        setShowGroups(false);
        setExportPolicy(null);
        onProject(result.project);
        if (result.event) {
          onTarget({ kind: 'event', eventId: result.event.id });
          const url = shareUrl(window.location.origin, { kind: 'event', eventId: result.event.id }, 'rules');
          if (target.kind === 'new_event') void navigator.clipboard?.writeText(url).catch(() => undefined);
          showToast(t(target.kind === 'new_event' ? 'events.manager.created' : 'events.manager.updated', { rev: result.event.revision }), 'success');
        } else if (result.version) {
          showToast(t('workspace.publish.done', { version: result.version.versionTag }), 'success');
          await refreshPublicRulesets();
        }
      },
      {
        onError: (error) => {
          if (reviewToAcknowledge(error) || hotfixToResolve(error)) {
            // The destination differs from what was reviewed: show it again instead of overwriting it.
            showToast(t('workspace.publish.changed'), 'error');
            void review();
            return true;
          }
          if (error instanceof ApiClientError && STALE.has(error.code)) {
            setReviewed(null);
            void onReload();
          }
          return false;
        },
      },
    );
  };

  return (
    <Panel
      title={t('workspace.publish.heading')}
      icon={Send}
      description={t('workspace.publish.description')}
      actions={<DocsLink page="guides/workflows/" label={t('docs.workflowsLink')} />}
    >
      {project.owner.kind === 'personal' && (
        <label className="block text-xs font-semibold text-slate-400">
          {t('workspace.publish.target')}
          <select
            value={targetKey}
            disabled={busy !== null}
            onChange={(e) => {
              const value = e.target.value;
              onTarget(value === 'new_event' ? { kind: 'new_event' } : { kind: 'event', eventId: value.slice('event:'.length) });
            }}
            className={`mt-1 ${inputClass}`}
          >
            <option value="new_event">{t('workspace.publish.newEvent')}</option>
            {activeEvents.map((event) => (
              <option key={event.id} value={`event:${event.id}`}>
                {t('workspace.publish.updateEvent', {
                  name: resolveLocalizedText(event.name, gameLocale) || event.id,
                  revision: event.revision,
                })}
              </option>
            ))}
          </select>
        </label>
      )}

      {blocker && (
        <Notice tone="error" title={t('workspace.publish.blocked')}>
          <p>{t('workspace.publish.blockedNote')}</p>
        </Notice>
      )}

      <Button
        tone="info"
        icon={data ? RefreshCw : Eye}
        busy={busy === 'review'}
        disabled={busy !== null || !canPublish || blocker !== null}
        onClick={() => void review()}
      >
        {t(data ? 'workspace.publish.reviewAgain' : 'workspace.publish.review')}
      </Button>

      {data && (
        <div className="space-y-4 border-t border-slate-800 pt-4">
          <p className="text-xs text-slate-300">{t('workspace.publish.pinned', { revision: data.revision })}</p>
          {outdated && <Notice tone="warning">{t('workspace.publish.outdated')}</Notice>}
          {data.hotfix && (
            <HotfixResolutionChoice
              hotfix={data.hotfix}
              value={resolution}
              disabled={busy !== null}
              onChange={(next) => void review(next)}
            />
          )}
          <Diagnostics items={data.diagnostics} locale={gameLocale} />
          <PublicationReviewPanel
            review={data.review}
            locale={gameLocale}
            acknowledged={acknowledged}
            onAcknowledgedChange={setAcknowledged}
          />
          {data.diff && <RulesetDiffView diff={data.diff} locale={gameLocale} />}

          {target.kind === 'ruleset' && (
            <div className="space-y-3">
              <label className="block text-xs font-semibold text-slate-400">
                {t('organizer.publish.versionTag')}
                <input
                  value={versionTag}
                  placeholder={data.suggestedVersionTag ?? 'v1.0.0'}
                  onChange={(e) => setVersionTag(e.target.value)}
                  className={`mt-1 block font-mono sm:max-w-xs ${inputClass}`}
                />
              </label>
              <ChangelogEditor value={changelog} onChange={setChangelog} />
            </div>
          )}
          {target.kind === 'new_event' && (
            <div className="space-y-3 text-xs text-slate-200">
              <label className="block font-semibold text-slate-400">
                {t('workspace.publish.eventName')}
                <input
                  value={eventName}
                  maxLength={100}
                  placeholder={project.name}
                  onChange={(e) => setEventName(e.target.value)}
                  className={`mt-1 block sm:max-w-md ${inputClass}`}
                />
              </label>
              <label className="block font-semibold text-slate-400">
                {t('events.manager.durationLabel')}: {t('events.manager.durationDays', { days: durationDays })}
                <input
                  type="range"
                  min={1}
                  max={30}
                  value={durationDays}
                  onChange={(e) => setDurationDays(Number(e.target.value))}
                  className="mt-1 block w-full sm:max-w-md"
                />
              </label>
              <PublicationSettings
                value={visibility}
                onChange={(next) => {
                  setShowGroups(next.showGroups);
                  // Only a choice made here counts as one: another file may start with another policy.
                  if (exportPolicyOf(next) !== exportPolicyOf(visibility)) setExportPolicy(exportPolicyOf(next));
                }}
              />
            </div>
          )}

          {waiting && (
            <p role="status" className="text-xs text-amber-200">
              {t('workspace.publish.wait', { time: new Date(waitUntil).toLocaleTimeString(locale) })}
            </p>
          )}
          <Button
            tone="primary"
            icon={Send}
            busy={busy === 'publish'}
            disabled={
              busy !== null || !canPublish || outdated || !ready || waiting || (data.hotfix !== null && resolution === null)
            }
            onClick={publish}
          >
            {t(target.kind === 'event' ? 'workspace.publish.update' : 'workspace.publish.publish')}
          </Button>
        </div>
      )}
    </Panel>
  );
}
