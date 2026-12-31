import React, { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { CheckCircle2, Users } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';
import { formatDate, useErrorMessage } from '../lib/eligibility';
import type { InviteOutcome } from '../lib/invites';
import type { Eligibility, WatchPerson } from '../lib/types';
import { EligibilityReasons, ReconfirmButton, useDiscordRedirectNotice } from './DiscordEligibilityPanel';
import { LoginPrompt } from './LoginPrompt';
import { Button, Loading, Notice, Panel, StateText } from './ui';
import { Avatar } from './watch/WatchStatus';

export interface InvitePreview {
  name: string;
  /** Set when an organization owns it. */
  org?: { name: string };
  /** Null once the account that made the invite is gone. */
  invitedBy: WatchPerson | null;
  expiresAt: number;
}

/**
 * The page of an invite link: what it is to and who invited, also before the login. Somebody logged out
 * chooses once, "log in and join": the server joins them as soon as the login is done, and shows this page
 * again only when that failed. Somebody logged in confirms here.
 */
export function InvitePage({
  token,
  texts,
  unmet,
  load,
  accept,
  outcomeOf,
  onJoined,
  openLink,
  backLink,
}: {
  token: string;
  /** The first part of this page's translation keys. */
  texts: 'watch' | 'workspace';
  /** What the logged-in person lacks for joining. */
  unmet: Eligibility | null;
  load: (token: string) => Promise<InvitePreview>;
  accept: (token: string) => Promise<{ id: string; name: string }>;
  outcomeOf: (error: unknown) => InviteOutcome | null;
  onJoined: (id: string) => Promise<void>;
  openLink: (id: string) => React.ReactNode;
  backLink: React.ReactNode;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { auth, showToast } = useApp();
  useDiscordRedirectNotice();
  const errorMessage = useErrorMessage();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<InviteOutcome | null>(null);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const actions = useRef({ load, outcomeOf });
  actions.current = { load, outcomeOf };

  useEffect(() => {
    if (auth.loading) return;
    let stale = false;
    actions.current.load(token).then(
      (found) => !stale && setPreview(found),
      // The page still works without the names: joining reports what is wrong.
      (error) => !stale && setOutcome(actions.current.outcomeOf(error)),
    );
    return () => {
      stale = true;
    };
  }, [auth.loading, auth.authenticated, token]);

  const join = async () => {
    setBusy(true);
    try {
      const { id, name } = await accept(token);
      showToast(t(`${texts}.invite.joined`, { name }), 'success');
      await onJoined(id);
    } catch (error) {
      const known = outcomeOf(error);
      setOutcome(known);
      if (!known) showToast(errorMessage(error, t('common.actionFailed')), 'error');
    } finally {
      setBusy(false);
    }
  };

  const content = () => {
    if (auth.loading) return <Loading label={t('common.loading')} />;
    if (outcome?.kind === 'gone' || outcome?.kind === 'full') {
      return (
        <Notice tone={outcome.kind === 'gone' ? 'error' : 'warning'}>
          <p>{t(`${texts}.invite.${outcome.kind}`)}</p>
          {backLink}
        </Notice>
      );
    }
    if (outcome?.kind === 'member') {
      return (
        <div className="space-y-3">
          <StateText tone="good" icon={CheckCircle2}>
            {t(`${texts}.invite.already`)}
          </StateText>
          <div>{openLink(outcome.id)}</div>
        </div>
      );
    }
    return (
      <>
        {preview && (
          <div className="space-y-1">
            <p className="break-words text-base font-bold text-slate-100">{preview.name}</p>
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-slate-400">
              {preview.invitedBy && (
                <>
                  <Avatar person={preview.invitedBy} />
                  <span>{t('watch.invite.from', { name: preview.invitedBy.displayName ?? preview.invitedBy.username })}</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>{t('organizer.mcp.expires', { at: formatDate(preview.expiresAt, locale) })}</span>
            </p>
          </div>
        )}
        <p className="rounded-xl border border-slate-800 bg-[#0b0f19] p-4 text-xs leading-relaxed text-slate-300">
          {preview?.org ? t(`${texts}.invite.aboutOrg`, { org: preview.org.name }) : t(`${texts}.invite.about`)}
        </p>
        {!auth.authenticated ? (
          <LoginPrompt message={t(`${texts}.invite.loginFirst`)} onJoin={join} />
        ) : (
          <>
            {unmet && (
              <Notice tone="warning" title={t('watch.invite.notEligible')}>
                <EligibilityReasons eligibility={unmet} />
                <ReconfirmButton />
              </Notice>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button tone="primary" icon={Users} busy={busy} disabled={busy || unmet !== null} onClick={() => void join()}>
                {t(`${texts}.invite.join`)}
              </Button>
              <Link to="/" search={{}} className="text-xs text-slate-400 underline hover:text-slate-200">
                {t('watch.invite.notNow')}
              </Link>
            </div>
          </>
        )}
      </>
    );
  };

  return (
    <div className="mx-auto max-w-md">
      <Panel title={t(`${texts}.invite.heading`)} icon={Users}>
        {content()}
      </Panel>
    </div>
  );
}
