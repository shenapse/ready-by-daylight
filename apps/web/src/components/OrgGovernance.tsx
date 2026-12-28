import React, { useState } from 'react';
import { AlertTriangle, BadgeCheck, Crown, Loader2, Send } from 'lucide-react';
import { useI18n } from '../i18n';
import { submitOrgRepresentative, transferOrgOwnership, updateOrgMemberRole } from '../lib/api';
import { useApp } from '../lib/context';
import { formatDate, useErrorMessage } from '../lib/eligibility';
import type { OrgMemberItem, OrgRepresentativeStatus, OrgRole } from '../lib/types';
import { GuildVerificationPicker } from './DiscordEligibilityPanel';

/** The organization's representative check, re-done every six months by the owner. */
export function OrgRepresentativePanel({
  orgSlug,
  representative,
  role,
  onChanged,
  restored = null,
  onLeave,
}: {
  orgSlug: string;
  representative: OrgRepresentativeStatus | undefined;
  role: OrgRole;
  onChanged: () => Promise<void> | void;
  /** The input from before a Discord check that this panel started: the panel opens with it. */
  restored?: { evidence: string; guildId: string } | null;
  onLeave: (input: { evidence: string; guildId: string }) => void;
}): React.JSX.Element | null {
  const { t, locale } = useI18n();
  const { auth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [method, setMethod] = useState<'discord_guild' | 'manual'>('discord_guild');
  const [verificationId, setVerificationId] = useState('');
  const [evidence, setEvidence] = useState(restored?.evidence ?? '');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(restored !== null);
  if (!representative) return null;

  const ok = representative.status === 'verified' && !representative.recheckSoon;
  const isOwner = role === 'owner';
  const approvedGuild = representative.guildId;
  const selectedGuildId =
    auth.guildVerifications?.find((v) => v.id === verificationId)?.guildId ?? null;
  const renewsAutomatically = approvedGuild !== null && selectedGuildId === approvedGuild;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { outcome } = await submitOrgRepresentative(
        orgSlug,
        method === 'discord_guild'
          ? { method, verificationId }
          : { method, evidence: evidence.trim() },
      );
      showToast(
        t(
          outcome === 'verified'
            ? 'eligibility.representative.updated'
            : method === 'manual'
              ? 'eligibility.representative.submitted'
              : 'eligibility.representative.guildSubmitted',
        ),
        'success',
      );
      setEvidence('');
      setOpen(false);
      await onChanged();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`space-y-2 rounded-2xl border p-4 text-xs ${
        ok ? 'border-slate-800 bg-[#111623]' : 'border-amber-500/45 bg-amber-950/25 text-amber-100'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 font-semibold">
          {ok ? (
            <BadgeCheck className="h-4 w-4 text-emerald-300" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-amber-300" />
          )}
          {t(`eligibility.representative.status.${representative.status}`)}
          {representative.recheckBy !== null && (
            <span className="font-normal text-slate-400">
              {t('eligibility.representative.recheckBy', {
                date: formatDate(representative.recheckBy, locale),
              })}
            </span>
          )}
        </p>
        {isOwner && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="rounded-xl border border-sky-500/50 bg-sky-950/40 px-3 py-1.5 font-semibold text-sky-200 hover:bg-sky-900/50"
          >
            {t('eligibility.representative.recheckButton')}
          </button>
        )}
      </div>
      {representative.method && (
        <p className="text-slate-400">
          {representative.method === 'discord_guild'
            ? t('eligibility.representative.viaGuild', {
                guild: representative.guildName ?? representative.guildId ?? '',
                basis: representative.basis ? t(`eligibility.guild.basis.${representative.basis}`) : '',
              })
            : t('eligibility.representative.viaManual')}
        </p>
      )}
      <p className="text-slate-400">
        {approvedGuild
          ? t('eligibility.representative.approvedGuild', {
              guild: `${representative.guildName ?? ''} (${approvedGuild})`,
            })
          : t('eligibility.representative.noApprovedGuild')}
      </p>
      {representative.pendingReview && (
        <p className="text-sky-300">
          {representative.pendingMethod === 'discord_guild'
            ? t('eligibility.representative.pendingGuild', {
                guild: `${representative.pendingGuildName ?? ''} (${representative.pendingGuildId ?? ''})`,
              })
            : t('eligibility.representative.pending')}
        </p>
      )}
      {representative.reviewFeedback && (
        <p className="text-slate-300">
          {t('eligibility.representative.feedback', { feedback: representative.reviewFeedback })}
        </p>
      )}
      {!ok && !isOwner && <p>{t('eligibility.representative.askOwner')}</p>}

      {isOwner && open && (
        <form onSubmit={(e) => void submit(e)} className="space-y-2 pt-1">
          <MethodChooser method={method} onChange={setMethod} />
          {method === 'discord_guild' ? (
            <>
              <GuildVerificationPicker
                selectedId={verificationId}
                onSelect={setVerificationId}
                preferGuildId={approvedGuild}
                initialGuildId={restored?.guildId}
                onLeave={(guildId) => onLeave({ evidence, guildId })}
              />
              {verificationId && (
                <p className={renewsAutomatically ? 'text-emerald-300' : 'text-sky-300'}>
                  {t(
                    renewsAutomatically
                      ? 'eligibility.representative.willRenew'
                      : approvedGuild
                        ? 'eligibility.representative.otherGuildReview'
                        : 'eligibility.representative.unboundGuildReview',
                  )}
                </p>
              )}
            </>
          ) : (
            <textarea
              rows={3}
              required
              minLength={20}
              maxLength={4000}
              value={evidence}
              onChange={(e) => setEvidence(e.target.value)}
              placeholder={t('eligibility.representative.manualPlaceholder')}
              className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
            />
          )}
          <button
            type="submit"
            disabled={busy || (method === 'discord_guild' && !verificationId)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-3 py-1.5 font-bold text-white hover:bg-sky-600 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {t('common.submit')}
          </button>
        </form>
      )}
    </div>
  );
}

export function MethodChooser({
  method,
  onChange,
}: {
  method: 'discord_guild' | 'manual';
  onChange: (method: 'discord_guild' | 'manual') => void;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap gap-3 text-slate-200">
      {(['discord_guild', 'manual'] as const).map((value) => (
        <label key={value} className="flex items-center gap-1.5">
          <input
            type="radio"
            name="representative-method"
            checked={method === value}
            onChange={() => onChange(value)}
          />
          {t(`eligibility.representative.method.${value}`)}
        </label>
      ))}
    </div>
  );
}

/** Owner-only: promote/demote a member, or hand over ownership. */
export function MemberRoleControls({
  orgSlug,
  member,
  onChanged,
}: {
  orgSlug: string;
  member: OrgMemberItem;
  onChanged: () => Promise<void> | void;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { showToast, refreshAuth } = useApp();
  const errorMessage = useErrorMessage();
  const [busy, setBusy] = useState(false);
  if (member.role === 'owner') return null;

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await action();
      showToast(success, 'success');
      await onChanged();
      await refreshAuth();
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      <select
        aria-label={t('organizer.members.role')}
        disabled={busy}
        value={member.role}
        onChange={(e) => {
          const role = e.target.value as 'admin' | 'editor';
          void run(() => updateOrgMemberRole(orgSlug, member.userId, role), t('organizer.members.roleChanged'));
        }}
        className="rounded-lg border border-slate-700 bg-[#111623] px-2 py-1 text-xs text-slate-100"
      >
        <option value="admin">{t('organizer.members.roleAdmin')}</option>
        <option value="editor">{t('organizer.members.roleEditor')}</option>
      </select>
      <button
        type="button"
        disabled={busy}
        title={t('organizer.members.transfer')}
        onClick={() => {
          if (!window.confirm(t('organizer.members.transferConfirm', { name: member.displayName || member.username })))
            return;
          void run(() => transferOrgOwnership(orgSlug, member.userId), t('organizer.members.transferred'));
        }}
        className="rounded-lg border border-amber-500/30 bg-amber-950/30 p-1.5 text-amber-300 hover:bg-amber-900/40"
      >
        <Crown className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
