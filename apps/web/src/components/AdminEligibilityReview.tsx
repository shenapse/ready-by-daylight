import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, XCircle } from 'lucide-react';
import { useI18n } from '../i18n';
import { getAdminRepresentativeRechecks, reviewAdminRepresentative } from '../lib/api';
import { useApp } from '../lib/context';
import { formatDate, useErrorMessage } from '../lib/eligibility';
import type { AdminOrgRequestItem, AdminRepresentativeRecheckItem } from '../lib/types';
import { EligibilityReasons } from './DiscordEligibilityPanel';

/** The proof a reviewer needs: activity, representative evidence and the applicant's eligibility. */
export function AdminRequestProof({ request }: { request: AdminOrgRequestItem }): React.JSX.Element {
  const { t, locale } = useI18n();
  const rep = request.representative;
  const { discord, eligibilityNow, eligibilityAtApplication } = request.applicant;
  return (
    <div className="mt-3 grid gap-2 text-xs md:grid-cols-2">
      <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-slate-300">
        <p className="mb-1 font-semibold text-slate-400">{t('admin.requests.activityEvidence')}</p>
        <p className="whitespace-pre-wrap break-words">
          {request.activityEvidence || t('admin.requests.noEvidence')}
        </p>
      </div>
      <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-slate-300">
        <p className="mb-1 font-semibold text-slate-400">{t('admin.requests.representative')}</p>
        {!rep?.method ? (
          <p className="text-amber-300">{t('admin.requests.noRepresentative')}</p>
        ) : rep.method === 'discord_guild' ? (
          <p>
            {t('eligibility.representative.viaGuild', {
              guild: `${rep.guildName ?? ''} (${rep.guildId ?? ''})`,
              basis: rep.basis ? t(`eligibility.guild.basis.${rep.basis}`) : '',
            })}{' '}
            · {formatDate(rep.verifiedAt, locale)}
          </p>
        ) : (
          <>
            <p className="text-amber-200">{t('admin.requests.manualEvidence')}</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{rep.manualEvidence}</p>
          </>
        )}
      </div>
      <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-slate-300 md:col-span-2">
        <p className="mb-1 font-semibold text-slate-400">{t('admin.requests.applicantEligibility')}</p>
        {discord && (
          <p className="mb-2 text-slate-400">
            {t('admin.requests.discordFacts', {
              created: formatDate(discord.accountCreatedAt, locale),
              verified: formatDate(discord.verifiedAt, locale),
              email: discord.emailVerified ? '✓' : '✗',
              mfa: discord.mfaEnabled ? '✓' : '✗',
            })}
          </p>
        )}
        {eligibilityNow && (
          <div className="mb-2">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">
              {t('admin.requests.eligibilityNow')}
            </p>
            <EligibilityReasons eligibility={eligibilityNow} />
          </div>
        )}
        {eligibilityAtApplication && (
          <div>
            <p className="text-[11px] uppercase tracking-wider text-slate-500">
              {t('admin.requests.eligibilityAtApplication')}
            </p>
            <EligibilityReasons eligibility={eligibilityAtApplication} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Manual representative re-checks submitted by organization owners. */
export function AdminRepresentativeRechecks(): React.JSX.Element | null {
  const { t, locale } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [items, setItems] = useState<AdminRepresentativeRecheckItem[]>([]);
  const [feedback, setFeedback] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await getAdminRepresentativeRechecks());
    } catch (err) {
      showToast(errorMessage(err, 'Failed to load re-checks.'), 'error');
    }
  }, [showToast, errorMessage]);

  useEffect(() => {
    void load();
  }, [load]);

  if (items.length === 0) return null;

  const review = async (item: AdminRepresentativeRecheckItem, decision: 'confirm' | 'reject') => {
    const orgId = item.org.id;
    setBusy(orgId);
    try {
      // The submission time pins the review to what is on screen: a newer one is refused.
      await reviewAdminRepresentative(orgId, decision, (feedback[orgId] ?? '').trim(), item.submittedAt);
      showToast(t('admin.rechecks.done'), 'success');
      await load();
    } catch (err) {
      showToast(errorMessage(err, 'Review failed.'), 'error');
      await load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-sky-500/40 bg-sky-950/20 p-4 text-xs">
      <h2 className="text-sm font-bold text-sky-100">{t('admin.rechecks.heading')}</h2>
      {items.map((item) => (
        <div key={item.org.id} className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-slate-100">
              {item.org.name} <span className="font-mono text-slate-400">/{item.org.slug}</span> · @
              {item.ownerUsername} · {formatDate(item.submittedAt, locale)}
            </p>
            {item.org.contactUrl && (
              <a
                href={item.org.contactUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex items-center gap-1 text-sky-300 hover:underline"
              >
                {t('admin.rechecks.contact')}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
          <p className="text-slate-400">
            {t(`eligibility.representative.status.${item.org.representative.status}`)}
          </p>
          <p className="text-slate-400">
            {item.approvedGuild
              ? t('eligibility.representative.approvedGuild', {
                  guild: `${item.approvedGuild.guildName ?? ''} (${item.approvedGuild.guildId})`,
                })
              : t('eligibility.representative.noApprovedGuild')}
          </p>
          {item.method === 'discord_guild' && item.guild ? (
            <div className="rounded-lg border border-sky-500/30 bg-sky-950/30 p-2 text-sky-100">
              <p className="font-semibold">
                {t(item.approvedGuild ? 'admin.rechecks.differentGuild' : 'admin.rechecks.newGuild')}
              </p>
              <p>
                {t('eligibility.representative.viaGuild', {
                  guild: `${item.guild.guildName ?? ''} (${item.guild.guildId ?? ''})`,
                  basis: item.guild.basis ? t(`eligibility.guild.basis.${item.guild.basis}`) : '',
                })}{' '}
                · {formatDate(item.guild.checkedAt, locale)}
              </p>
              <p className="text-sky-200/80">{t('admin.rechecks.guildConfirmEffect')}</p>
            </div>
          ) : (
            <>
              <p className="text-amber-200">{t('admin.requests.manualEvidence')}</p>
              <p className="whitespace-pre-wrap break-words text-slate-200">{item.evidence}</p>
            </>
          )}
          {!item.submittedByOwner && (
            <p className="text-amber-300">{t('admin.rechecks.ownerChanged')}</p>
          )}
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={feedback[item.org.id] ?? ''}
              onChange={(e) => setFeedback((prev) => ({ ...prev, [item.org.id]: e.target.value }))}
              placeholder={t('admin.requests.feedbackPlaceholder')}
              className="flex-1 rounded-xl border border-slate-700 bg-[#111623] px-3 py-2 text-xs text-slate-100"
            />
            <button
              type="button"
              disabled={busy === item.org.id || !item.submittedByOwner}
              onClick={() => void review(item, 'confirm')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 font-bold text-white disabled:opacity-50"
            >
              {busy === item.org.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              {t('admin.rechecks.confirm')}
            </button>
            <button
              type="button"
              disabled={busy === item.org.id || !(feedback[item.org.id] ?? '').trim()}
              onClick={() => void review(item, 'reject')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 font-bold text-white disabled:opacity-50"
            >
              <XCircle className="h-3.5 w-3.5" />
              {t('admin.requests.reject')}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
