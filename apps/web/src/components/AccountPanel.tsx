import React, { useEffect, useRef, useState } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { Trash2, UserRound } from 'lucide-react';
import { useI18n } from '../i18n';
import { deleteAccount } from '../lib/api';
import { useApp } from '../lib/context';
import { useAction } from '../lib/useAction';
import { Button, inputClass, Notice, Panel } from './ui';

/** `/organizer#account` leads to this panel. */
export const ACCOUNT_HASH = 'account';

/**
 * Brings the panel into view when the address names it. It is the last one of a page whose other
 * parts are still loading, so it is kept there until they have settled or the person scrolls.
 */
function useScrollToPanel(shown: boolean): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null);
  const named = useRouterState({ select: (s) => s.location.hash === ACCOUNT_HASH });

  useEffect(() => {
    const panel = ref.current;
    if (!shown || !named || !panel) return;
    let top = 0;
    let offset = 0;
    const measure = () => {
      top = panel.getBoundingClientRect().top;
      offset = top + window.scrollY;
    };
    const scroll = () => {
      panel.scrollIntoView();
      measure();
    };
    panel.focus({ preventScroll: true });
    scroll();
    const observer = new ResizeObserver(() => {
      const [seenTop, seenOffset] = [top, offset];
      measure();
      // Only what loads above moves the panel, and the browser may have made up for that by itself.
      if (Math.abs(offset - seenOffset) > 1 && Math.abs(top - seenTop) > 1) scroll();
    });
    observer.observe(document.body);
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) window.removeEventListener(type, stop);
    };
    const timer = window.setTimeout(stop, 3000);
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
      window.addEventListener(type, stop, { passive: true });
    }
    return stop;
  }, [shown, named]);

  return ref;
}

/** Deletes the logged-in person's account after they typed their username. */
export function AccountPanel(): React.JSX.Element | null {
  const { t } = useI18n();
  const { auth, refreshAuth } = useApp();
  const { busy, run } = useAction();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const panelRef = useScrollToPanel(auth.user !== null);
  if (!auth.user) return null;

  const { username, suspendedAt } = auth.user;
  const owned = auth.memberships.filter((membership) => membership.role === 'owner');

  return (
    // Below the sticky header, which has a second row on phones.
    <div
      ref={panelRef}
      id={ACCOUNT_HASH}
      role="region"
      aria-label={t('account.title')}
      tabIndex={-1}
      className="scroll-mt-24 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:scroll-mt-18"
    >
      <Panel title={t('account.title')} icon={UserRound} description={t('account.description')}>
        {suspendedAt ? (
          <Notice tone="warning">{t('error.account_suspended')}</Notice>
        ) : owned.length > 0 ? (
          <Notice tone="warning">
            {t('account.ownsOrganizations', { names: owned.map((org) => org.orgName).join(', ') })}
          </Notice>
        ) : !open ? (
          <Button tone="danger" icon={Trash2} onClick={() => setOpen(true)}>
            {t('account.delete')}
          </Button>
        ) : (
          <form
            className="max-w-xl space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                'delete',
                async () => {
                  await deleteAccount(typed.trim());
                  await refreshAuth();
                },
                { success: t('account.deleted') },
              );
            }}
          >
            <Notice tone="error" title={t('account.warningTitle')}>
              <p>{t('account.warning')}</p>
            </Notice>
            <label className="block space-y-1 text-xs text-slate-300">
              <span>{t('account.confirmLabel', { username })}</span>
              <input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className={inputClass}
              />
            </label>
            <div className="flex gap-2">
              <Button type="submit" tone="danger" icon={Trash2} busy={busy === 'delete'} disabled={typed.trim() !== username}>
                {t('account.deleteForever')}
              </Button>
              <Button
                disabled={busy !== null}
                onClick={() => {
                  setOpen(false);
                  setTyped('');
                }}
              >
                {t('common.cancel')}
              </Button>
            </div>
          </form>
        )}
      </Panel>
    </div>
  );
}
