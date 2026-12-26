import React, { useState } from 'react';
import { UserCog } from 'lucide-react';
import { useI18n } from '../i18n';
import { devLogin, logout, seedDevSample, type DevLogin } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { Button } from './ui';

/**
 * The development accounts. The first five are the plain roles; the others are in a state of their
 * own, which the sample data (`apps/api/src/dev-seed.ts`) or the simulated Discord facts give them.
 */
const DEV_ACCOUNTS: readonly (DevLogin & { label: string })[] = [
  { persona: 'organizer', label: 'dev.account.organizer' },
  { persona: 'collaborator', label: 'dev.account.collaborator' },
  { persona: 'applicant', label: 'dev.account.applicant' },
  { persona: 'reviewer', label: 'dev.account.reviewer' },
  { persona: 'admin', label: 'dev.account.admin' },
  { persona: 'organizer', username: 'suspended-org-owner', label: 'dev.account.suspendedOrgOwner' },
  { persona: 'applicant', username: 'suspended-user', label: 'dev.account.suspendedUser' },
  {
    persona: 'applicant',
    username: 'new-account',
    accountAgeDays: 1,
    emailVerified: false,
    mfaEnabled: false,
    label: 'dev.account.newAccount',
  },
  { persona: 'applicant', username: 'stale-discord', verifiedDaysAgo: 220, label: 'dev.account.staleDiscord' },
];

/** The ID that the API gives a development account. */
const accountId = ({ persona, username }: DevLogin): string => `dev-${persona}${username ? `-${username}` : ''}`;

/** Switches between the development accounts on any page. Only where the development login is on. */
export function DevAccountSwitcher(): React.JSX.Element | null {
  const { t } = useI18n();
  const { auth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!auth.devAuthEnabled) return null;

  // Pages load their data once per visit, so a reload is what shows them as the other account.
  const runAndReload = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      window.location.reload();
    } catch (error) {
      showToast(errorMessage(error, t('common.actionFailed')), 'error');
      setBusy(false);
    }
  };

  const current = DEV_ACCOUNTS.find((account) => accountId(account) === auth.user?.id);
  const currentLabel = current ? t(current.label) : (auth.user?.username ?? t('dev.account.none'));

  return (
    // Above the fixed navigation on phones.
    <div className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] left-3 z-40 max-w-[calc(100vw-1.5rem)] text-xs lg:bottom-4">
      {open && (
        <div id="dev-accounts" className="mb-2 w-72 max-w-full space-y-3 rounded-xl border border-amber-500/50 bg-[#111623] p-3 shadow-xl shadow-black/60">
          <label className="block space-y-1.5">
            <span className="font-bold text-amber-400">{t('dev.switchAccount')}</span>
            <select
              value={current ? accountId(current) : auth.user ? 'other' : ''}
              disabled={busy}
              onChange={(e) => {
                const account = DEV_ACCOUNTS.find((entry) => accountId(entry) === e.target.value);
                void runAndReload(async () => {
                  if (!account) return logout();
                  const { label: _label, ...login } = account;
                  return devLogin(login);
                });
              }}
              className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] px-2 py-2 text-slate-100"
            >
              <option value="">{t('dev.account.none')}</option>
              {auth.user && !current && (
                <option value="other" disabled>
                  {auth.user.username}
                </option>
              )}
              {DEV_ACCOUNTS.map((account) => (
                <option key={accountId(account)} value={accountId(account)}>
                  {t(account.label)}
                </option>
              ))}
            </select>
          </label>
          <Button disabled={busy} onClick={() => void runAndReload(seedDevSample)}>
            {t('dev.seed')}
          </Button>
          <p className="text-slate-400">{t('dev.seedHint')}</p>
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-controls="dev-accounts"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-amber-500/50 bg-[#111623]/95 px-3 py-1.5 font-semibold text-amber-300 shadow-lg shadow-black/50 hover:border-amber-400"
      >
        <UserCog className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{currentLabel}</span>
      </button>
    </div>
  );
}
