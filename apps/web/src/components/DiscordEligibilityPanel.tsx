import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { useI18n } from '../i18n';
import { devGuildVerify, discordAuthUrl } from '../lib/api';
import { useApp } from '../lib/context';
import { describeUnmetReason, formatDate, useErrorMessage } from '../lib/eligibility';
import { loginReturnTo } from '../lib/returnTo';
import type { Eligibility, EligibilitySummary, EligibilityUnmetCode, EligibilityUnmetReason, GuildVerificationItem } from '../lib/types';

const CAPABILITY_ORDER: Array<keyof EligibilitySummary> = [
  'personalProject',
  'personalGithub',
  'temporaryEvent',
  'orgApplication',
  'orgOwner',
  'orgManager',
  'orgCollaborator',
  'orgCollaboratorPublishing',
];

/** Shows the result of a Discord redirect (`?discord=...`) once. For every page with a `ReconfirmButton`, which returns to it, and those that a login by an invite leads to. */
export function useDiscordRedirectNotice(): void {
  const { t } = useI18n();
  const { showToast, refreshAuth } = useApp();
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const result = url.searchParams.get('discord');
    if (!result) return;
    const ok = ['reconfirmed', 'guild_verified', 'joined', 'already_joined'].includes(result);
    showToast(t(`eligibility.redirect.${result}`), ok ? 'success' : 'error');
    url.searchParams.delete('discord');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    void refreshAuth();
  }, [showToast, t, refreshAuth]);
}

export function EligibilityReasons({ eligibility }: { eligibility: Eligibility }): React.JSX.Element {
  const { t, locale } = useI18n();
  if (eligibility.eligible) {
    return (
      <span className="inline-flex items-center gap-1 text-emerald-300">
        <CheckCircle2 className="h-3.5 w-3.5" />
        {t('eligibility.met')}
      </span>
    );
  }
  return (
    <ul className="space-y-1">
      {eligibility.unmet.map((reason) => (
        <li key={reason.code} className="flex items-start gap-1.5 text-amber-200">
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{describeUnmetReason(reason, t, locale)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Returns to this page. `onLeave` runs before the page goes to Discord, to keep what was typed. */
export function ReconfirmButton({ onLeave }: { onLeave?: () => void }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <a
      href={discordAuthUrl('reconfirm', undefined, loginReturnTo(window.location))}
      onClick={onLeave}
      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-500"
    >
      <RefreshCw className="h-3.5 w-3.5" />
      {t('eligibility.reconfirmButton')}
    </a>
  );
}

/**
 * What keeps the account from organizing, and the re-confirm action. Shows nothing to an account
 * that can run a temporary event, until its Discord check is about to lapse.
 */
export function DiscordEligibilityPanel({
  capabilities = CAPABILITY_ORDER,
  onLeave,
}: {
  capabilities?: Array<keyof EligibilitySummary>;
  onLeave?: () => void;
}): React.JSX.Element | null {
  const { t, locale } = useI18n();
  const { auth } = useApp();
  const discord = auth.discord;
  const eligibility = auth.eligibility;
  if (!discord || !eligibility) return null;

  const now = Date.now();
  const expired = discord.reconfirmBy !== null && now >= discord.reconfirmBy;
  const needsReconfirm = discord.verifiedAt === null || expired;
  const isDevAccount = auth.user?.discordId.startsWith('dev-') ?? false;
  const blocked = capabilities.filter((key) => !eligibility[key].eligible);
  // Features with stricter requirements say so where they are used. This panel is for an account
  // that cannot organize at all, or is about to lose that.
  if (eligibility.temporaryEvent.eligible && !needsReconfirm && !discord.reconfirmSoon) return null;

  // What the person can do about it, once each. Waiting for the account to age is not one of them:
  // the date differs by capability, so it stays with the capability below.
  const actions = new Map<EligibilityUnmetCode, EligibilityUnmetReason>();
  for (const key of blocked) {
    for (const reason of eligibility[key].unmet) {
      if (reason.code !== 'account_too_new' && !actions.has(reason.code)) actions.set(reason.code, reason);
    }
  }
  // The banner already asks for the re-confirmation.
  if (needsReconfirm) {
    actions.delete('discord_reconfirm_required');
    actions.delete('discord_reconfirm_expired');
  }

  return (
    <section className="space-y-3 rounded-2xl border border-amber-500/30 bg-[#111623] p-4 text-xs sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
          {blocked.length > 0
            ? t('eligibility.someUnmet', { count: blocked.length, total: capabilities.length })
            : t('eligibility.heading')}
        </h2>
        {!isDevAccount && <ReconfirmButton onLeave={onLeave} />}
      </div>

      {(needsReconfirm || discord.reconfirmSoon) && (
        <p role="alert" className="text-amber-100">
          {discord.verifiedAt === null
            ? t('eligibility.reconfirmMissing')
            : expired
              ? t('eligibility.reconfirmExpired', { date: formatDate(discord.reconfirmBy, locale) })
              : t('eligibility.reconfirmSoon', { date: formatDate(discord.reconfirmBy, locale) })}
        </p>
      )}

      {actions.size > 0 && (
        <ul className="space-y-1">
          {[...actions.values()].map((reason) => (
            <li key={reason.code} className="flex items-start gap-1.5 text-amber-200">
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{describeUnmetReason(reason, t, locale)}</span>
            </li>
          ))}
        </ul>
      )}

      {blocked.length > 0 && (
        <details className="group">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-semibold text-slate-300 hover:text-slate-100 [&::-webkit-details-marker]:hidden">
            {t('eligibility.byCapability')}
            <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <ul className="mt-2 divide-y divide-slate-800 rounded-xl border border-slate-800 bg-[#0b0f19]">
            {blocked.map((key) => (
              <li key={key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
                <span className="font-semibold text-slate-200">{t(`eligibility.capability.${key}`)}</span>
                <span className="text-slate-400">
                  {eligibility[key].unmet
                    .map((reason) =>
                      t(`eligibility.short.${reason.code}`, { date: formatDate(reason.eligibleAt, locale) }),
                    )
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
          {isDevAccount && <p className="mt-2 text-amber-300/80">{t('eligibility.devNote')}</p>}
        </details>
      )}
    </section>
  );
}

/**
 * Verifies a chosen Discord server (owner, Administrator or Manage Server) and lets the user pick
 * one of their recent checks. Only the chosen server is ever checked or stored.
 */
export function GuildVerificationPicker({
  selectedId,
  onSelect,
  preferGuildId = null,
  initialGuildId = '',
  onLeave,
}: {
  selectedId: string;
  onSelect: (id: string) => void;
  /** Pre-select a check of this server (the organization's approved one) when there is one. */
  preferGuildId?: string | null;
  initialGuildId?: string;
  /** Runs before the page goes to Discord, to keep what was typed. */
  onLeave: (guildId: string) => void;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { auth, refreshAuth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [guildId, setGuildId] = useState(initialGuildId);
  const [busy, setBusy] = useState(false);
  const verifications: GuildVerificationItem[] = useMemo(
    () => auth.guildVerifications ?? [],
    [auth.guildVerifications],
  );
  const isDevAccount = auth.user?.discordId.startsWith('dev-') ?? false;
  const validId = /^\d{17,20}$/.test(guildId.trim());

  useEffect(() => {
    if (selectedId && verifications.some((v) => v.id === selectedId)) return;
    const preferred =
      (preferGuildId && verifications.find((v) => v.guildId === preferGuildId)) || verifications[0];
    if (preferred) onSelect(preferred.id);
  }, [selectedId, verifications, onSelect, preferGuildId]);

  const verify = async () => {
    if (!validId) return;
    if (!isDevAccount) {
      onLeave(guildId);
      window.location.href = discordAuthUrl('guild', guildId);
      return;
    }
    setBusy(true);
    try {
      const { verification } = await devGuildVerify(guildId);
      await refreshAuth();
      onSelect(verification.id);
      showToast(t('eligibility.redirect.guild_verified'), 'success');
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
      <p className="text-slate-400">{t('eligibility.guild.help')}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          inputMode="numeric"
          value={guildId}
          onChange={(e) => setGuildId(e.target.value)}
          placeholder={t('eligibility.guild.idPlaceholder')}
          className="flex-1 rounded-xl border border-slate-700 bg-[#111623] px-3 py-2 font-mono text-xs text-slate-100"
        />
        <button
          type="button"
          disabled={!validId || busy}
          onClick={() => void verify()}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
          {t('eligibility.guild.verifyButton')}
        </button>
      </div>
      {verifications.length === 0 ? (
        <p className="text-slate-400">{t('eligibility.guild.none')}</p>
      ) : (
        <fieldset className="space-y-1">
          <legend className="mb-1 font-semibold text-slate-300">{t('eligibility.guild.choose')}</legend>
          {verifications.map((v) => (
            <label key={v.id} className="flex items-center gap-2 text-slate-200">
              <input
                type="radio"
                name="guild-verification"
                checked={selectedId === v.id}
                onChange={() => onSelect(v.id)}
              />
              <span>
                {v.guildName} <span className="font-mono text-slate-400">({v.guildId})</span> ·{' '}
                {t(`eligibility.guild.basis.${v.basis}`)} · {formatDate(v.verifiedAt, locale)}
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
