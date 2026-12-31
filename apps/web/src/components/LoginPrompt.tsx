import React, { useState } from 'react';
import { LogIn } from 'lucide-react';
import { useI18n } from '../i18n';
import { devLogin, discordAuthUrl } from '../lib/api';
import { useApp } from '../lib/context';
import { loginReturnTo } from '../lib/returnTo';
import { LoginTerms } from './SiteFooter';
import { Button } from './ui';

/** Asks for the login that a page needs, and returns to the page afterwards. */
export function LoginPrompt({
  message,
  onJoin,
}: {
  message: string;
  /** For the page of an invite: the login completes it. Called after a development login, which stays on the page. */
  onJoin?: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { auth, refreshAuth } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-300">{message}</p>
      <a
        href={discordAuthUrl('login', undefined, loginReturnTo(window.location), onJoin !== undefined)}
        className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
      >
        <LogIn className="h-4 w-4" />
        {t(onJoin ? 'invite.loginAndJoin' : 'oauth.loginDiscord')}
      </a>
      <LoginTerms />
      {auth.devAuthEnabled && (
        <div className="rounded-xl border border-amber-500/35 p-3">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-amber-400">{t('organizer.devLoginHeading')}</p>
          <div className="flex flex-wrap gap-2">
            {(['organizer', 'collaborator'] as const).map((persona) => (
              <Button
                key={persona}
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void devLogin({ persona })
                    .then(refreshAuth)
                    .then(onJoin)
                    .finally(() => setBusy(false));
                }}
              >
                {persona}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
