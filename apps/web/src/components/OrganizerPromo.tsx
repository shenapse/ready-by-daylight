import React, { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Building2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';

const DISMISSED_STORAGE_KEY = 'rbd:organizerPromoDismissed';

function readDismissed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(DISMISSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * A one-line pointer from the player-facing top page to the organizer guide. Hidden for people who
 * already organize (members of an organization, or anyone running the local sandbox) and once closed.
 */
export function OrganizerPromo(): React.JSX.Element | null {
  const { t } = useI18n();
  const { auth, sandbox } = useApp();
  const [dismissed, setDismissed] = useState(readDismissed);

  if (dismissed || auth.loading || auth.memberships.length > 0 || sandbox.active) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_STORAGE_KEY, '1');
    } catch {
      // ignore
    }
  };

  return (
    <aside className="flex items-center gap-3 rounded-2xl border border-violet-500/30 bg-violet-950/20 px-4 py-2.5 text-xs text-violet-100">
      <Building2 className="h-4 w-4 shrink-0 text-violet-300" aria-hidden="true" />
      <p className="min-w-0 flex-1">
        <span>{t('organizerPromo.text')}</span>{' '}
        <Link
          to="/organizer"
          className="whitespace-nowrap font-semibold text-violet-300 underline decoration-dotted hover:text-white"
        >
          {t('organizerPromo.link')} →
        </Link>
      </p>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('common.close')}
        className="shrink-0 rounded-lg p-1 text-violet-300/80 transition hover:bg-violet-900/40 hover:text-white"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </aside>
  );
}
