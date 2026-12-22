import React, { useState } from 'react';
import { Trash2, UserRound } from 'lucide-react';
import { useI18n } from '../i18n';
import { deleteAccount } from '../lib/api';
import { useApp } from '../lib/context';
import { useAction } from '../lib/useAction';
import { Button, inputClass, Notice, Panel } from './ui';

/** Deletes the logged-in person's account after they typed their username. */
export function AccountPanel(): React.JSX.Element | null {
  const { t } = useI18n();
  const { auth, refreshAuth } = useApp();
  const { busy, run } = useAction();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  if (!auth.user) return null;

  const { username, suspendedAt } = auth.user;
  const owned = auth.memberships.filter((membership) => membership.role === 'owner');

  return (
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
  );
}
