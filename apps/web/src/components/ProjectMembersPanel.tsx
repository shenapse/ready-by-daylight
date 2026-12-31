import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Link2, LogOut, RefreshCw, Trash2, Users } from 'lucide-react';
import { useI18n } from '../i18n';
import { createProjectInvite, getProjectMembers, removeProjectMember, revokeProjectInvite } from '../lib/api';
import { useApp } from '../lib/context';
import { storeProjectDraft } from '../lib/draftStorage';
import { formatDate } from '../lib/eligibility';
import type { ProjectDetail, ProjectInvite, ProjectMember, ProjectMembersResponse } from '../lib/types';
import { useAction } from '../lib/useAction';
import { CodeBlock } from './CodeBlock';
import { useConfirm } from './ConfirmDialog';
import { Button, Loading, Notice, Panel } from './ui';
import { Avatar } from './watch/WatchStatus';

const ROW = 'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-300';

/** The editors invited to this one project, and the links that invite them. */
export function ProjectMembersPanel({ project, canAuthor }: { project: ProjectDetail; canAuthor: boolean }): React.JSX.Element {
  const { t, locale } = useI18n();
  const { auth } = useApp();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { busy, run } = useAction();
  const [data, setData] = useState<ProjectMembersResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [created, setCreated] = useState<{ url: string; invite: ProjectInvite } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await getProjectMembers(project.id));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [project.id]);
  useEffect(() => void load(), [load]);

  if (!data) {
    return failed ? (
      <Notice tone="error">
        <p>{t('workspace.members.loadFailed')}</p>
        <Button icon={RefreshCw} onClick={() => void load()}>
          {t('common.refresh')}
        </Button>
      </Notice>
    ) : (
      <Loading label={t('common.loading')} />
    );
  }

  const { members, invites, limit, canManage } = data;
  const freeSeats = Math.max(0, limit - members.length);
  const org = project.owner.kind === 'org' ? project.owner.orgName : null;

  const remove = async (member: ProjectMember) => {
    const confirmed = await confirm({
      title: t('watch.team.removeConfirm', { name: member.displayName ?? member.username }),
      body: t('workspace.members.removeNote'),
      confirm: t('common.remove'),
      danger: true,
    });
    if (!confirmed) return;
    await run(
      `remove:${member.id}`,
      async () => {
        await removeProjectMember(project.id, member.id);
        // The server ends every open link with a removal.
        setCreated(null);
        await load();
      },
      { success: t('watch.team.removed') },
    );
  };
  const leave = async (userId: string) => {
    const confirmed = await confirm({
      title: t('watch.team.leaveConfirm', { name: project.name }),
      body: t('workspace.members.leaveNote'),
      confirm: t('watch.team.leave'),
      danger: true,
    });
    if (!confirmed) return;
    await run('leave', async () => {
      await removeProjectMember(project.id, userId);
      storeProjectDraft(userId, project.id, null);
      await navigate({ to: '/workspace' });
    });
  };

  return (
    <div className="space-y-4">
      <Panel
        title={t('workspace.members.heading', { count: members.length, limit })}
        icon={Users}
        description={t(project.isGuest ? 'workspace.members.self' : 'workspace.members.note')}
      >
        {org && !project.isGuest && <p className="text-xs text-slate-400">{t('workspace.members.orgNote', { org })}</p>}
        {members.length === 0 && <p className="text-xs text-slate-400">{t('workspace.members.none')}</p>}
        <ul className="space-y-1.5">
          {members.map((member) => (
            <li key={member.id} className={ROW}>
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <Avatar person={member} />
                <span className="truncate font-semibold text-slate-200">{member.displayName ?? member.username}</span>
                <span className="text-slate-400">{t('watch.team.joined', { date: formatDate(member.joinedAt, locale) })}</span>
              </span>
              {member.id === auth.user?.id ? (
                <Button tone="danger" icon={LogOut} disabled={busy !== null} busy={busy === 'leave'} onClick={() => void leave(member.id)}>
                  {t('watch.team.leave')}
                </Button>
              ) : (
                canManage && (
                  <Button tone="danger" icon={Trash2} disabled={busy !== null} busy={busy === `remove:${member.id}`} onClick={() => void remove(member)}>
                    {t('common.remove')}
                  </Button>
                )
              )}
            </li>
          ))}
        </ul>
        {!canManage && !project.isGuest && <p className="text-xs text-slate-400">{t('workspace.members.managersOnly')}</p>}
      </Panel>

      {canManage && (
        <Panel title={t('watch.team.inviteHeading')} icon={Link2} description={t('workspace.members.inviteNote')}>
          {project.management === 'github' && <Notice>{t('workspace.members.githubNote')}</Notice>}
          <Button
            tone="primary"
            icon={Link2}
            busy={busy === 'invite'}
            disabled={busy !== null || !canAuthor || freeSeats === 0}
            onClick={() =>
              void run('invite', async () => {
                const { inviteToken, invite } = await createProjectInvite(project.id, { maxUses: 1 });
                setCreated({ url: `${window.location.origin}/workspace/invite/${inviteToken}`, invite });
                await load();
              })
            }
          >
            {t('watch.team.createInvite')}
          </Button>
          {freeSeats === 0 && <p className="text-xs text-amber-200">{t('watch.team.full')}</p>}
          {created && (
            <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-950/20 p-3">
              <p className="text-xs font-semibold text-amber-100">{t('watch.team.shownOnce')}</p>
              <CodeBlock title={t('watch.team.linkTitle', { date: formatDate(created.invite.expiresAt, locale) })} code={created.url} />
              <button type="button" onClick={() => setCreated(null)} className="text-xs text-slate-400 underline hover:text-slate-200">
                {t('watch.copied')}
              </button>
            </div>
          )}
          {invites.length > 0 && (
            <ul className="space-y-1.5">
              {invites.map((invite) => (
                <li key={invite.id} className={ROW}>
                  <span>
                    {t('watch.team.inviteUses', { count: invite.useCount, max: invite.maxUses })} ·{' '}
                    {t('organizer.mcp.expires', { at: formatDate(invite.expiresAt, locale) })}
                  </span>
                  <Button
                    tone="danger"
                    icon={Trash2}
                    disabled={busy !== null}
                    onClick={() =>
                      void run(
                        `revoke:${invite.id}`,
                        async () => {
                          await revokeProjectInvite(project.id, invite.id);
                          if (created?.invite.id === invite.id) setCreated(null);
                          await load();
                        },
                        { success: t('watch.team.inviteRevoked') },
                      )
                    }
                  >
                    {t('common.revoke')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </div>
  );
}
