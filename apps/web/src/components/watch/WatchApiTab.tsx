import React, { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { KeyRound, Terminal, Trash2 } from 'lucide-react';
import { useI18n } from '../../i18n';
import { createWatchToken, revokeWatchToken } from '../../lib/api';
import { formatDate } from '../../lib/eligibility';
import { REPOSITORY_URL } from '../../lib/site';
import type { CreatedWatchToken, WatchlistDetails, WatchTokenAccess } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { checkBuildsCommand, parseTargetPath, watchCurl, WATCH_NAME_MAX } from '../../lib/watch';
import { CodeBlock } from '../ProjectMcpPanel';
import { Button, inputClass, Notice } from '../ui';

/** Watchlist → API: for services that keep their builds elsewhere. */
export function WatchApiTab({
  details,
  canManage,
  onReload,
}: {
  details: WatchlistDetails;
  canManage: boolean;
  onReload: () => Promise<void>;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const { busy, run } = useAction();
  const { watchlist, target, tokens, limits } = details;
  const [name, setName] = useState('CI');
  const [access, setAccess] = useState<WatchTokenAccess>('sync');
  const [expiresInDays, setExpiresInDays] = useState(90);
  const [created, setCreated] = useState<CreatedWatchToken | null>(null);
  const formatTime = (ms: number | null) => formatDate(ms, locale);
  const origin = window.location.origin;
  const command = checkBuildsCommand(parseTargetPath(target.path), origin);

  return (
    <div className="space-y-4">
    <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
      <div className="space-y-1">
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
          <KeyRound className="h-4 w-4 text-sky-300" />
          {t('watch.tokens.heading')}
        </h2>
        <p className="text-xs leading-relaxed text-slate-400">{t('watch.tokens.description')}</p>
        <p className="wrap-anywhere text-xs text-slate-400">
          {t('watch.tokens.endpoint')}:{' '}
          <span className="font-mono text-slate-300">
            PUT {origin}/api/watch/v1/lists/{watchlist.id}/builds
          </span>
        </p>
      </div>
      {!watchlist.canManage && <Notice>{t('watch.managersOnly')}</Notice>}

      {watchlist.canManage && (
        <>
          <section className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-200">
              <KeyRound className="h-4 w-4 text-amber-300" />
              {t('watch.tokens.new')}
            </h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="text-xs text-slate-400">
                {t('organizer.mcp.tokenName')}
                <input value={name} maxLength={WATCH_NAME_MAX} onChange={(e) => setName(e.target.value)} className={`mt-1 ${inputClass}`} />
              </label>
              <label className="text-xs text-slate-400">
                {t('organizer.mcp.access')}
                <select value={access} onChange={(e) => setAccess(e.target.value as WatchTokenAccess)} className={`mt-1 ${inputClass}`}>
                  <option value="sync">{t('watch.tokens.access.sync')}</option>
                  <option value="read">{t('watch.tokens.access.read')}</option>
                </select>
              </label>
              <label className="text-xs text-slate-400">
                {t('organizer.mcp.expiresInDays')}
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={expiresInDays}
                  onChange={(e) => setExpiresInDays(Math.min(90, Math.max(1, Math.trunc(Number(e.target.value)) || 90)))}
                  className={`mt-1 ${inputClass}`}
                />
              </label>
            </div>
            <Button
              tone="primary"
              icon={KeyRound}
              busy={busy === 'create'}
              disabled={busy !== null || !canManage || !name.trim() || tokens.length >= limits.tokens}
              onClick={() =>
                void run('create', async () => {
                  setCreated(await createWatchToken(watchlist.id, { name: name.trim(), access, expiresInDays }));
                  await onReload();
                })
              }
            >
              {t('organizer.mcp.createToken')}
            </Button>
            {tokens.length >= limits.tokens && <p className="text-xs text-amber-200">{t('watch.tokens.full', { limit: limits.tokens })}</p>}

            {created && (
              <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-950/20 p-3">
                <p className="text-xs font-semibold text-amber-100">{t('watch.tokens.shownOnce')}</p>
                <CodeBlock title={t('watch.tokens.token')} code={created.token} />
                <CodeBlock title="curl" code={watchCurl(created.endpoint, created.token, created.apiToken.access)} />
                {created.apiToken.access === 'sync' && (
                  <p className="text-xs text-slate-300">
                    {t('watch.tokens.replaceNote')}
                    {details.gallery && <> {t('watch.tokens.galleryNote')}</>}
                  </p>
                )}
                <button type="button" onClick={() => setCreated(null)} className="text-xs text-slate-400 underline hover:text-slate-200">
                  {t('watch.copied')}
                </button>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-bold text-slate-200">{t('watch.tokens.active')}</h3>
            {tokens.length === 0 ? (
              <p className="text-xs text-slate-400">{t('watch.tokens.none')}</p>
            ) : (
              <ul className="space-y-1.5">
                {tokens.map((token) => (
                  <li key={token.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs">
                    <div className="min-w-0 space-y-0.5">
                      <p className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-200">
                        {token.name}
                        <span className="font-mono text-slate-400">{token.tokenPrefix}…</span>
                      </p>
                      <p className="text-slate-400">
                        {t(`watch.tokens.access.${token.access}`)} · {t('organizer.mcp.expires', { at: formatTime(token.expiresAt) })} ·{' '}
                        {t('organizer.mcp.lastUsed', { at: formatTime(token.lastUsedAt) })}
                      </p>
                    </div>
                    <Button
                      tone="danger"
                      icon={Trash2}
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          `revoke:${token.id}`,
                          async () => {
                            await revokeWatchToken(watchlist.id, token.id);
                            if (created?.apiToken.id === token.id) setCreated(null);
                            await onReload();
                          },
                          { success: t('organizer.mcp.revoked') },
                        )
                      }
                    >
                      {t('common.revoke')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

    </div>

      {/* The other way in: nothing is stored here, so it is not part of the Sync API. */}
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
          <Terminal className="h-4 w-4 text-sky-300" />
          {t('watch.tokens.pipelineHeading')}
        </h2>
        <p className="text-xs leading-relaxed text-slate-400">
          {t('watch.tokens.pipeline')}{' '}
          <Link to="/watch/$listId" params={{ listId: watchlist.id }} search={{ tab: 'notifications' }} className="font-semibold text-sky-300 underline">
            {t('watch.tab.notifications')}
          </Link>
        </p>
        <CodeBlock title="CLI" code={command} />
        <a href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-sky-300 underline">
          {t('watch.tokens.cliSource')}
        </a>
      </section>
    </div>
  );
}
