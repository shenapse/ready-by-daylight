import React, { useEffect, useId, useRef, useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { Loader2, LogIn, LogOut, UserRound } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';
import type { AuthUser } from '../lib/types';
import { useSignOut } from '../lib/signOut';
import { ACCOUNT_HASH } from './AccountPanel';
import { LoginPrompt } from './LoginPrompt';

const ITEM_CLASS =
  'flex w-full items-center gap-2.5 px-3.5 py-3 text-left text-sm font-medium text-slate-200 hover:bg-slate-800 focus-visible:bg-slate-800';

function Avatar({ user }: { user: AuthUser }): React.JSX.Element {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (user.avatarUrl && user.avatarUrl !== failedUrl) {
    return (
      <img
        src={user.avatarUrl}
        alt=""
        onError={() => setFailedUrl(user.avatarUrl)}
        className="h-full w-full rounded-full object-cover"
      />
    );
  }
  return <span aria-hidden="true">{user.username.slice(0, 2).toUpperCase()}</span>;
}

/** The header's account button: who is logged in and the way out, or the login. */
export function AccountMenu(): React.JSX.Element {
  const { t } = useI18n();
  const { auth } = useApp();
  const { busy, signOut } = useSignOut();
  const href = useRouterState({ select: (s) => s.location.href });
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const { user } = auth;
  const userId = user?.id;

  useEffect(() => setOpen(false), [href, userId]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // As wide as the avatar, so that the header stays in place for those who are logged in.
  if (auth.loading) {
    return (
      <div className="h-8 w-8 shrink-0 animate-pulse rounded-full border border-slate-700 bg-slate-800" role="img" aria-label={t('common.loading')} />
    );
  }

  const logOut = async () => {
    if (busy) return;
    // The focused item goes away with the menu, or already has. A question returns the focus to where it was.
    const close = () => {
      const focused = document.activeElement;
      if (focused === document.body || rootRef.current?.contains(focused)) buttonRef.current?.focus();
      setOpen(false);
    };
    await signOut(close);
    close();
  };

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={user ? t('account.menu', { name: user.displayName || user.username }) : t('account.login')}
        onClick={() => setOpen((current) => !current)}
        // The area to tap reaches past the button, but not into the controls beside it.
        className={`relative flex h-8 min-w-8 items-center justify-center border text-xs font-bold transition after:absolute after:-inset-y-1.5 after:-left-1 after:-right-2 after:content-[''] hover:border-sky-500/60 ${
          user
            ? 'w-8 rounded-full border-slate-600 bg-slate-800 text-slate-200'
            : 'gap-1 rounded-full border-slate-700/90 bg-[#111623] text-slate-300 hover:text-white min-[23.4rem]:rounded-lg min-[23.4rem]:px-2'
        }`}
      >
        {user ? (
          <Avatar user={user} />
        ) : (
          <>
            <LogIn className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            {/* The narrowest phones have no room for it. */}
            <span className="hidden font-semibold min-[23.4rem]:inline">{t('account.login')}</span>
          </>
        )}
      </button>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label={t('account.label')}
          // Scrolls by itself above the fixed navigation on landscape phones.
          className="absolute right-0 top-full z-30 mt-1.5 max-h-[calc(100dvh-9rem)] w-72 max-w-[calc(100vw-1.5rem)] overflow-y-auto whitespace-normal rounded-xl border border-slate-700 bg-[#0f1420] shadow-2xl shadow-black/80"
        >
          {user ? (
            <>
              <div className="space-y-1 px-3.5 py-3">
                <p className="text-sm font-bold text-slate-100 wrap-anywhere">{user.displayName || user.username}</p>
                <p className="text-xs text-slate-400 wrap-anywhere">@{user.username}</p>
                {user.platformRole !== 'user' && (
                  <p>
                    <span className="inline-block rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                      {t(`admin.role.${user.platformRole}`)}
                    </span>
                  </p>
                )}
              </div>
              <Link
                to="/organizer"
                hash={ACCOUNT_HASH}
                onClick={() => {
                  setOpen(false);
                  // Already there: the router only scrolls.
                  document.getElementById(ACCOUNT_HASH)?.focus({ preventScroll: true });
                }}
                className={`${ITEM_CLASS} border-t border-slate-800/80`}
              >
                <UserRound className="h-4 w-4 shrink-0" aria-hidden="true" />
                {t('account.title')}
              </Link>
              <button
                type="button"
                // Not `disabled`, which would drop the keyboard focus.
                aria-disabled={busy}
                onClick={() => void logOut()}
                className={`${ITEM_CLASS} border-t-4 border-slate-800/80 aria-disabled:cursor-not-allowed aria-disabled:text-slate-400`}
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                {t('organizer.logout')}
              </button>
            </>
          ) : (
            <div className="p-3.5">
              <LoginPrompt message={t('account.loginPrompt')} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
