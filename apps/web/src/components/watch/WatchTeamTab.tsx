import React, { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Building2, Link2, Trash2, Users } from 'lucide-react';
import { useI18n } from '../../i18n';
import { createWatchInvite, removeWatchMember, revokeWatchInvite } from '../../lib/api';
import { useApp } from '../../lib/context';
import { formatDate } from '../../lib/eligibility';
import type { WatchInvite, WatchlistDetails, WatchMember } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { useConfirm } from '../ConfirmDialog';
import { CodeBlock } from '../ProjectMcpPanel';
import { Badge, Button, Panel } from '../ui';
import { Avatar } from './WatchStatus';

/**
 * The people of one watchlist. An organization's members have access by their membership, which is managed
 * on the organizer page. Here its managers invite editors to this list alone.
 */
export function WatchTeamTab({
  details,
  canManage,
  onLeave,
  onReload,
}: {
  details: WatchlistDetails;
  /** The person may invite; removing and revoking are always open to the owner or a manager. */
  canManage: boolean;
  onLeave: () => void;
  onReload: () => Promise<void>;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { auth } = useApp();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const { watchlist, members, invites, limits } = details;
  const [created, setCreated] = useState<{ url: string; invite: WatchInvite } | null>(null);

  const { org } = watchlist;
  const invited = members.filter(({ role, isGuest }) => (org ? isGuest : role === 'editor'));
  const shown = org ? invited : members;
  const seats = org ? limits.editors : (limits.members ?? limits.editors + 1);
  const freeSeats = Math.max(0, seats - shown.length);
  const scope = org && { list: watchlist.name, org: org.name };
  const remove = async (member: WatchMember) => {
    const confirmed = await confirm({
      title: t('watch.team.removeConfirm', { name: member.displayName ?? member.username }),
      body: t(org ? 'watch.team.removeGuestNote' : 'watch.team.removeNote'),
      confirm: t('common.remove'),
      danger: true,
    });
    if (!confirmed) return;
    await run(
      `remove:${member.id}`,
      async () => {
        await removeWatchMember(watchlist.id, member.id);
        await onReload();
      },
      { success: t('watch.team.removed') },
    );
  };

  return (
    <div className="space-y-4">
      <Panel
        title={t(org ? 'watch.team.guests' : 'watch.team.members', { count: shown.length, limit: seats })}
        icon={Users}
        description={scope ? t(watchlist.isGuest ? 'watch.team.guestSelf' : 'watch.team.guestsNote', scope) : undefined}
      >
        {shown.length === 0 && <p className="text-xs text-slate-400">{t('watch.team.noGuests')}</p>}
        <ul className="space-y-1.5">
          {shown.map((member) => (
            <li key={member.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs">
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <Avatar person={member} />
                <span className="truncate font-semibold text-slate-200">{member.displayName ?? member.username}</span>
                <Badge tone={member.role === 'owner' ? 'info' : 'neutral'}>{t(`watch.role.${member.role}`)}</Badge>
                <span className="text-slate-400">{t('watch.team.joined', { date: formatDate(member.joinedAt, locale) })}</span>
              </span>
              {member.role !== 'owner' &&
                (member.id === auth.user?.id ? (
                  <Button tone="danger" disabled={busy !== null} onClick={onLeave}>
                    {t('watch.team.leave')}
                  </Button>
                ) : (
                  watchlist.canManage && (
                    <Button tone="danger" icon={Trash2} disabled={busy !== null} busy={busy === `remove:${member.id}`} onClick={() => void remove(member)}>
                      {t('common.remove')}
                    </Button>
                  )
                ))}
            </li>
          ))}
        </ul>
      </Panel>

      {watchlist.canManage && (
        <Panel
          title={org ? t('watch.team.inviteGuest', { list: watchlist.name }) : t('watch.team.inviteHeading')}
          icon={Link2}
          description={t('watch.team.inviteNote')}
        >
          {!org && members.length === 1 && <p className="text-xs text-slate-400">{t('watch.team.solo')}</p>}
          <Button
            tone="primary"
            icon={Link2}
            busy={busy === 'invite'}
            disabled={busy !== null || !canManage || freeSeats === 0}
            onClick={() =>
              void run('invite', async () => {
                // One link for the whole team: it admits as many as there are seats.
                const { inviteToken, invite } = await createWatchInvite(watchlist.id, { maxUses: freeSeats });
                setCreated({ url: `${window.location.origin}/watch/invite/${inviteToken}`, invite });
                await onReload();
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
                <li key={invite.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-300">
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
                          await revokeWatchInvite(watchlist.id, invite.id);
                          if (created?.invite.id === invite.id) setCreated(null);
                          await onReload();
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

      {org && !watchlist.isGuest && (
        <Panel
          title={t('watch.team.orgHeading', { org: org.name, count: members.length - invited.length })}
          icon={Building2}
          description={t('watch.team.org', { org: org.name })}
        >
          {watchlist.canManage && (
            <Link to="/organizer" className="text-xs font-semibold text-sky-300 underline">
              {t('watch.team.manageMembers')}
            </Link>
          )}
        </Panel>
      )}
    </div>
  );
}
