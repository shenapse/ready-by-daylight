import React from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { InvitePage } from '../components/InvitePage';
import { buttonClass } from '../components/ui';
import { useI18n } from '../i18n';
import { acceptProjectInvite, getProjectInvite } from '../lib/api';
import { useApp } from '../lib/context';
import { inviteOutcome } from '../lib/invites';

/** Joins one project as an editor, of a person or an organization. */
export function ProjectInvitePage(): React.JSX.Element {
  const { t } = useI18n();
  const { token = '' } = useParams({ strict: false });
  const { auth } = useApp();
  const navigate = useNavigate();
  const needed = auth.eligibility?.projectCollaborator;
  return (
    <InvitePage
      token={token}
      texts="workspace"
      unmet={needed && !needed.eligible ? needed : null}
      load={async (invite) => {
        const { project, ...rest } = await getProjectInvite(invite);
        return { ...rest, name: project.name };
      }}
      accept={async (invite) => (await acceptProjectInvite(invite)).project}
      outcomeOf={(error) => inviteOutcome(error, 'projectId')}
      onJoined={(projectId) => navigate({ to: '/workspace/$projectId', params: { projectId }, replace: true })}
      openLink={(projectId) => (
        <Link to="/workspace/$projectId" params={{ projectId }} className={buttonClass('primary')}>
          {t('workspace.invite.open')}
        </Link>
      )}
      backLink={
        <Link to="/workspace" className="font-semibold underline">
          {t('workspace.back')}
        </Link>
      }
    />
  );
}
