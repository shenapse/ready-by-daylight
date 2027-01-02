import React from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { Link } from '@tanstack/react-router';
import { ExternalLink, Send } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';
import { summarizeSettings } from '../lib/rulesetSettings';
import type { ShareTarget } from '../lib/shareLinks';
import type { LiveProjectEvent, ProjectDetail } from '../lib/types';
import type { LiveSettings } from './ProjectVisibility';
import { ShareLinkButton } from './ShareLinkButton';
import { Badge, Button, buttonClass } from './ui';

/** The links to give to players, and the page that they open. */
export function PlayerLinks({ target }: { target: ShareTarget }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap gap-1.5">
      <ShareLinkButton target={target} destination="rules" />
      <ShareLinkButton target={target} destination="craft" />
      {target.kind === 'event' ? (
        <Link to="/e/$eventId" params={{ eventId: target.eventId }} className={buttonClass()}>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          {t('events.manager.open')}
        </Link>
      ) : (
        <OpenLivePage orgSlug={target.orgSlug} rulesetSlug={target.rulesetSlug} />
      )}
    </div>
  );
}

export function OpenLivePage({ orgSlug, rulesetSlug }: { orgSlug: string; rulesetSlug: string }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Link to="/rules/$orgSlug/$rulesetSlug" params={{ orgSlug, rulesetSlug }} search={{}} className={buttonClass()}>
      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      {t('workspace.live.openPage')}
    </Link>
  );
}

/** `onlyFiles`: the files differ from the published ones, but publishing them would change nothing. */
export function UnpublishedBadge({ onlyFiles }: { onlyFiles: boolean | null }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Badge tone={onlyFiles ? 'neutral' : 'warning'}>
      {t(onlyFiles ? 'workspace.onlyFilesChanged' : 'workspace.unpublishedChanges')}
    </Badge>
  );
}

const ROW = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2';

/** What players can open now, for the head of the project's page, with the links to give them. */
export function ProjectLiveSummary({
  project,
  live,
  onPublishTab,
}: {
  project: ProjectDetail;
  live: Pick<LiveSettings, 'ruleset' | 'failed'>;
  onPublishTab: () => void;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { owner, published, liveEvents, isGuest } = project;
  const [first, ...more] = liveEvents;
  let content: React.ReactNode;
  if (owner.kind === 'org' && published) {
    content = <LiveRuleset project={project} orgSlug={owner.orgSlug} versionTag={published.version.versionTag} suspended={owner.suspended} live={live} />;
  } else if (first) {
    const changed = more.filter((event) => event.hasUnpublishedChanges);
    content = (
      <>
        <LiveEvent event={first} />
        {more.length > 0 && (
          <details>
            <summary className="cursor-pointer text-sky-300">
              {t('workspace.live.more', { count: more.length })}{' '}
              {changed.length > 0 && <UnpublishedBadge onlyFiles={changed.every((event) => event.onlyFilesChanged)} />}
            </summary>
            <div className="mt-2 space-y-2">
              {more.map((event) => (
                <LiveEvent key={event.id} event={event} />
              ))}
            </div>
          </details>
        )}
      </>
    );
  } else if (isGuest) {
    // Publishing is not up to them.
    return null;
  } else {
    content = (
      <div className={ROW}>
        <p>{t(project.events.length > 0 ? 'workspace.live.noEvent' : 'workspace.live.none')}</p>
        <Button icon={Send} onClick={onPublishTab}>
          {t('workspace.live.toPublish')}
        </Button>
      </div>
    );
  }
  return <div className="space-y-2 border-t border-slate-800 pt-3 text-xs text-slate-300">{content}</div>;
}

function LiveRuleset({
  project,
  orgSlug,
  versionTag,
  suspended,
  live: { ruleset, failed },
}: {
  project: ProjectDetail;
  orgSlug: string;
  versionTag: string;
  suspended: boolean;
  live: Pick<LiveSettings, 'ruleset' | 'failed'>;
}): React.JSX.Element {
  const { t } = useI18n();
  // Nobody can open these pages, so there is no link to give.
  const closed = suspended || ruleset?.moderationStatus === 'hidden';
  // Invited editors cannot read the settings. Settings that could not be read again may be wrong by now.
  const settings = project.isGuest
    ? null
    : failed
      ? t('workspace.visibility.unknown')
      : ruleset
        ? summarizeSettings(ruleset, t).join(' · ')
        : t('common.loading');
  return (
    <div className={ROW}>
      <p className="min-w-0">
        <span className="font-semibold">{t('workspace.live.label')}</span> <span className="font-mono">{versionTag}</span>
        {settings !== null && ` · ${settings}`}
      </p>
      {!closed && <PlayerLinks target={{ kind: 'public', orgSlug, rulesetSlug: project.slug }} />}
    </div>
  );
}

function LiveEvent({ event }: { event: LiveProjectEvent }): React.JSX.Element {
  const { t, locale } = useI18n();
  const { gameLocale } = useApp();
  return (
    <div className={ROW}>
      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="font-semibold">{t('workspace.live.label')}</span>
        <span className="break-words">{resolveLocalizedText(event.name, gameLocale) || event.id}</span>
        <span>
          · {t('events.manager.endsAt', { date: new Date(event.endsAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}
        </span>
        {event.hasUnpublishedChanges && <UnpublishedBadge onlyFiles={event.onlyFilesChanged} />}
      </p>
      <PlayerLinks target={{ kind: 'event', eventId: event.id }} />
    </div>
  );
}
