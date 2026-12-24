import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { useI18n } from '../i18n';
import { devGuildVerify, discordAuthUrl } from '../lib/api';
import { useApp } from '../lib/context';
import { describeUnmetReason, formatDate, useErrorMessage } from '../lib/eligibility';
import type { Eligibility, EligibilitySummary, GuildVerificationItem } from '../lib/types';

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

/** Shows the result of a Discord redirect (`/organizer?discord=...`) once. */
export function useDiscordRedirectNotice(): void {
  const { t } = useI18n();
  const { showToast, refreshAuth } = useApp();
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const result = url.searchParams.get('discord');
    if (!result) return;
    const ok = result === 'reconfirmed' || result === 'guild_verified';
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

export function ReconfirmButton(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <a
      href={discordAuthUrl('reconfirm')}
      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-500"
    >
      <RefreshCw className="h-3.5 w-3.5" />
      {t('eligibility.reconfirmButton')}
    </a>
  );
}

/** Discord verification facts, what each role needs, and the re-confirm action. */
export function DiscordEligibilityPanel({
  capabilities = CAPABILITY_ORDER,
}: {
  capabilities?: Array<keyof EligibilitySummary>;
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
  const unmetCount = capabilities.filter((key) => !eligibility[key].eligible).length;
  const allMet = unmetCount === 0 && !needsReconfirm;

  return (
    <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 text-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <ShieldCheck className="h-4 w-4 text-indigo-300" />
            {t('eligibility.heading')}
          </h2>
          <p className="mt-1 text-slate-400">{t('eligibility.intro')}</p>
        </div>
        {!isDevAccount && <ReconfirmButton />}
      </div>

      {(needsReconfirm || discord.reconfirmSoon) && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-amber-100"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {discord.verifiedAt === null
              ? t('eligibility.reconfirmMissing')
              : expired
                ? t('eligibility.reconfirmExpired', { date: formatDate(discord.reconfirmBy, locale) })
                : t('eligibility.reconfirmSoon', { date: formatDate(discord.reconfirmBy, locale) })}
          </span>
        </div>
      )}
      {isDevAccount && <p className="text-amber-300/80">{t('eligibility.devNote')}</p>}

      {/* Opens by itself only when something needs attention. */}
      <details key={allMet ? 'met' : 'unmet'} open={!allMet} className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2.5 font-semibold [&::-webkit-details-marker]:hidden">
          {allMet ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
          )}
          <span className={allMet ? 'text-emerald-200' : 'text-amber-200'}>
            {unmetCount === 0
              ? t('eligibility.allMet')
              : t('eligibility.someUnmet', { count: unmetCount, total: capabilities.length })}
          </span>
          <span className="ml-auto inline-flex items-center gap-1 text-slate-400">
            {t('eligibility.details')}
            <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden="true" />
          </span>
        </summary>
        <div className="mt-3 space-y-3">
          <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Fact label={t('eligibility.fact.verifiedAt')} value={formatDate(discord.verifiedAt, locale)} />
            <Fact label={t('eligibility.fact.reconfirmBy')} value={formatDate(discord.reconfirmBy, locale)} />
            <Fact
              label={t('eligibility.fact.accountCreated')}
              value={formatDate(discord.accountCreatedAt, locale)}
            />
            <Fact
              label={t('eligibility.fact.security')}
              value={`${t('eligibility.fact.email')}: ${yesNo(discord.emailVerified, t)} · MFA: ${yesNo(discord.mfaEnabled, t)}`}
            />
          </dl>

          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-[#0b0f19]">
            {capabilities.map((key) => {
              const item = eligibility[key];
              return (
                <div key={key} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,14rem)_1fr]">
                  <div>
                    <p className="font-semibold text-slate-200">{t(`eligibility.capability.${key}`)}</p>
                    <p className="text-xs text-slate-400">
                      {t('eligibility.requirement', {
                        days: item.requiredAccountAgeDays,
                        mfa: item.mfaRequired ? t('eligibility.mfaRequired') : t('eligibility.mfaOptional'),
                      })}
                    </p>
                  </div>
                  <EligibilityReasons eligibility={item} />
                </div>
              );
            })}
          </div>
        </div>
      </details>
    </section>
  );
}

function yesNo(value: boolean | null, t: (key: string) => string): string {
  return value === null ? t('eligibility.unknown') : value ? '✓' : '✗';
}

function Fact({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-2.5">
      <dt className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</dt>
      <dd className="mt-0.5 text-slate-200">{value}</dd>
    </div>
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
}: {
  selectedId: string;
  onSelect: (id: string) => void;
  /** Pre-select a check of this server (the organization's approved one) when there is one. */
  preferGuildId?: string | null;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { auth, refreshAuth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [guildId, setGuildId] = useState('');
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
