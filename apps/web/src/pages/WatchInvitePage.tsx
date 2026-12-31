import React from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { InvitePage } from '../components/InvitePage';
import { buttonClass } from '../components/ui';
import { useI18n } from '../i18n';
import { acceptWatchInvite, getWatchInvite } from '../lib/api';
import { useApp } from '../lib/context';
import { inviteOutcome } from '../lib/invites';
import { unmetForWatch } from '../lib/watch';

/** Joins one watchlist, of a person or an organization. */
export function WatchInvitePage(): React.JSX.Element {
  const { t } = useI18n();
  const { token = '' } = useParams({ strict: false });
  const { auth } = useApp();
  const navigate = useNavigate();
  return (
    <InvitePage
      token={token}
      texts="watch"
      unmet={unmetForWatch(auth, 'edit')}
      load={async (invite) => {
        const { watchlist, ...rest } = await getWatchInvite(invite);
        return { ...rest, name: watchlist.name };
      }}
      accept={async (invite) => (await acceptWatchInvite(invite)).watchlist}
      outcomeOf={(error) => inviteOutcome(error, 'watchlistId')}
      onJoined={(listId) => navigate({ to: '/watch/$listId', params: { listId }, search: {}, replace: true })}
      openLink={(listId) => (
        <Link to="/watch/$listId" params={{ listId }} search={{}} className={buttonClass('primary')}>
          {t('watch.open')}
        </Link>
      )}
      backLink={
        <Link to="/watch" className="font-semibold underline">
          {t('watch.back')}
        </Link>
      }
    />
  );
}
