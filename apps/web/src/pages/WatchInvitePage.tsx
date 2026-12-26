import React, { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { CheckCircle2, Users } from 'lucide-react';
import { EligibilityReasons, ReconfirmButton } from '../components/DiscordEligibilityPanel';
import { LoginPrompt } from '../components/LoginPrompt';
import { Button, buttonClass, Loading, Notice, Panel, StateText } from '../components/ui';
import { useI18n } from '../i18n';
import { acceptWatchInvite, ApiClientError } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { unmetForWatch } from '../lib/watch';

export type InviteOutcome = { kind: 'member'; listId: string } | { kind: 'full' } | { kind: 'gone' };

/** What a refused invite means for the page, or null for errors that trying again may solve. */
export function inviteOutcome(error: unknown): InviteOutcome | null {
  if (!(error instanceof ApiClientError)) return null;
  if (error.code === 'already_member' && error.details?.watchlistId) {
    return { kind: 'member', listId: error.details.watchlistId };
  }
  if (error.code === 'member_limit_exceeded') return { kind: 'full' };
  return error.status === 404 || error.code === 'invite_unavailable' ? { kind: 'gone' } : null;
}

/** Joins a personal watchlist. The API says nothing about the list before that, so neither does the page. */
export function WatchInvitePage(): React.JSX.Element {
  const { t } = useI18n();
  const { token = '' } = useParams({ strict: false });
  const { auth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<InviteOutcome | null>(null);
  const unmet = unmetForWatch(auth, 'edit');

  const join = async () => {
    setBusy(true);
    try {
      const { watchlist } = await acceptWatchInvite(token);
      showToast(t('watch.invite.joined', { name: watchlist.name }), 'success');
      await navigate({ to: '/watch/$listId', params: { listId: watchlist.id }, search: {} });
    } catch (error) {
      const known = inviteOutcome(error);
      setOutcome(known);
      if (!known) showToast(errorMessage(error, t('common.actionFailed')), 'error');
    } finally {
      setBusy(false);
    }
  };

  const content = () => {
    if (auth.loading) return <Loading label={t('common.loading')} />;
    if (outcome?.kind === 'gone') {
      return (
        <Notice tone="error">
          <p>{t('watch.invite.gone')}</p>
          <Link to="/watch" className="font-semibold underline">
            {t('watch.back')}
          </Link>
        </Notice>
      );
    }
    if (outcome?.kind === 'full') {
      return (
        <Notice tone="warning">
          <p>{t('watch.invite.full')}</p>
          <Link to="/watch" className="font-semibold underline">
            {t('watch.back')}
          </Link>
        </Notice>
      );
    }
    if (outcome?.kind === 'member') {
      return (
        <div className="space-y-3">
          <StateText tone="good" icon={CheckCircle2}>
            {t('watch.invite.already')}
          </StateText>
          <div>
            <Link to="/watch/$listId" params={{ listId: outcome.listId }} search={{}} className={buttonClass('primary')}>
              {t('watch.open')}
            </Link>
          </div>
        </div>
      );
    }
    return (
      <>
        <p className="rounded-xl border border-slate-800 bg-[#0b0f19] p-4 text-xs leading-relaxed text-slate-300">{t('watch.invite.about')}</p>
        {!auth.authenticated ? (
          <LoginPrompt message={t('watch.invite.loginFirst')} />
        ) : (
          <>
            {unmet && (
              <Notice tone="warning" title={t('watch.invite.notEligible')}>
                <EligibilityReasons eligibility={unmet} />
                <ReconfirmButton />
              </Notice>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button tone="primary" icon={Users} busy={busy} disabled={unmet !== null} onClick={() => void join()}>
                {t('watch.invite.join')}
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
      <Panel title={t('watch.invite.heading')} icon={Users}>
        {content()}
      </Panel>
    </div>
  );
}
