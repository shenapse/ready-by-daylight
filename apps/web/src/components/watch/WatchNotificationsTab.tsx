import React, { useState } from 'react';
import { AlertTriangle, BellOff, CheckCircle2, ExternalLink, History, Plus, Send, SlidersHorizontal, Trash2, Webhook, XCircle } from 'lucide-react';
import { useI18n } from '../../i18n';
import { createWatchWebhook, deleteWatchWebhook, resumeWatchWebhook, testWatchWebhook, updateWatchlist } from '../../lib/api';
import type { WatchlistDetails, WatchWebhook, WatchWebhookKind } from '../../lib/types';
import { useAction } from '../../lib/useAction';
import { isWebhookPaused, WATCH_NAME_MAX } from '../../lib/watch';
import { useConfirm } from '../ConfirmDialog';
import { CodeBlock } from '../ProjectMcpPanel';
import { Badge, Button, inputClass, Notice, Panel, SELECTED_SEGMENT, StateText } from '../ui';
import { NotifyModeCards, RelativeTime } from './WatchStatus';

const discordWebhookHelp = (locale: string): string =>
  `https://support.discord.com/hc/${locale === 'ja' ? 'ja' : 'en-us'}/articles/228383668-Intro-to-Webhooks`;

type TestResult = { ok: boolean; httpStatus: number | null; error: string | null };

export function WatchNotificationsTab({
  details,
  canManage,
  onDetails,
  onReload,
}: {
  details: WatchlistDetails;
  canManage: boolean;
  onDetails: (details: WatchlistDetails) => void;
  onReload: () => Promise<void>;
}): React.JSX.Element {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult>>({});
  const { watchlist, webhooks, deliveries, limits } = details;
  // The owner can always remove a destination, even without meeting the account requirements.
  const isManager = watchlist.canManage;

  const failure = ({ httpStatus, error }: TestResult): string => {
    if (httpStatus !== null) return `HTTP ${httpStatus}`;
    const known = error === 'timeout' || error === 'network_error' || error === 'secret_unreadable' || error === 'invalid_webhook_url';
    return known ? t(`watch.hooks.error.${error}`) : (error ?? t('common.error'));
  };
  const save = (key: string, change: Parameters<typeof updateWatchlist>[1]) =>
    void run(key, async () => onDetails(await updateWatchlist(watchlist.id, change)), { success: t('watch.saved') });
  const resume = (webhook: WatchWebhook) =>
    void run(
      `resume:${webhook.id}`,
      async () => {
        await resumeWatchWebhook(watchlist.id, webhook.id);
        await onReload();
      },
      { success: t('watch.hooks.resumed') },
    );
  const test = (webhook: WatchWebhook) =>
    void run(`test:${webhook.id}`, async () => {
      const result = await testWatchWebhook(watchlist.id, webhook.id);
      setTests((current) => ({ ...current, [webhook.id]: result }));
      await onReload();
    });
  const remove = async (webhook: WatchWebhook) => {
    const confirmed = await confirm({
      title: t('watch.hooks.removeConfirm', { name: webhook.label }),
      body: t('watch.hooks.removeNote'),
      confirm: t('common.remove'),
      danger: true,
    });
    if (!confirmed) return;
    await run(
      `remove:${webhook.id}`,
      async () => {
        await deleteWatchWebhook(watchlist.id, webhook.id);
        await onReload();
      },
      { success: t('watch.hooks.removed') },
    );
  };
  const testButton = (webhook: WatchWebhook) => (
    <Button icon={Send} busy={busy === `test:${webhook.id}`} disabled={busy !== null || !canManage} onClick={() => test(webhook)}>
      {t('watch.hooks.test')}
    </Button>
  );
  const testResult = (webhook: WatchWebhook) => {
    const result = tests[webhook.id];
    if (!result) return null;
    return result.ok ? (
      <StateText tone="good" icon={CheckCircle2}>
        {t('watch.hooks.testSent')}
      </StateText>
    ) : (
      <StateText tone="bad" icon={XCircle}>
        {t('watch.hooks.testFailed', { reason: failure(result) })}
      </StateText>
    );
  };

  return (
    <div className="space-y-4">
      {!isManager && <Notice>{t('watch.managersOnly')}</Notice>}
      {webhooks.filter(isWebhookPaused).map((webhook) => (
        <Notice key={webhook.id} tone="warning" title={t('watch.hooks.pausedTitle', { name: webhook.label, count: webhook.consecutiveFailures })}>
          <p>
            {(webhook.lastStatusCode !== null || webhook.lastError !== null) &&
              failure({ ok: false, httpStatus: webhook.lastStatusCode, error: webhook.lastError })}
            {webhook.pausedAt !== null && (
              <>
                {' '}
                · <RelativeTime at={webhook.pausedAt} />
              </>
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button tone="attention" busy={busy === `resume:${webhook.id}`} disabled={busy !== null || !canManage} onClick={() => resume(webhook)}>
              {t('watch.hooks.resume')}
            </Button>
            {testButton(webhook)}
            {testResult(webhook)}
          </div>
        </Notice>
      ))}

      <Panel title={t('watch.hooks.what')} icon={SlidersHorizontal}>
        <NotifyModeCards
          value={watchlist.notifyMode}
          disabled={!canManage || busy === 'mode'}
          onChange={(notifyMode) => save('mode', { notifyMode })}
        />
        {details.gallery && <p className="text-xs text-slate-400">{t('watch.mode.galleryNote')}</p>}
        <label className="flex cursor-pointer items-start gap-2 text-xs">
          <input
            type="checkbox"
            checked={watchlist.notifyOnTeamFix}
            disabled={!canManage || busy !== null}
            onChange={(e) => save('teamFix', { notifyOnTeamFix: e.target.checked })}
            className="mt-0.5"
          />
          <span>
            <span className="block font-semibold text-slate-200">{t('watch.hooks.teamFix')}</span>
            <span className="block text-slate-400">{t('watch.hooks.teamFixNote')}</span>
          </span>
        </label>
      </Panel>

      <Panel
        title={t('watch.hooks.destinations')}
        icon={Webhook}
        description={t('watch.hooks.limit', { count: webhooks.length, limit: limits.webhooks })}
        actions={
          !adding && (
            <Button tone="primary" icon={Plus} disabled={!canManage || webhooks.length >= limits.webhooks} onClick={() => setAdding(true)}>
              {t('watch.hooks.add')}
            </Button>
          )
        }
      >
        {adding && (
          <AddWebhookForm
            busy={busy !== null}
            onCancel={() => setAdding(false)}
            onAdd={(payload) =>
              void run('add', async () => {
                const { signingSecret } = await createWatchWebhook(watchlist.id, payload);
                setSecret(signingSecret ?? null);
                setAdding(false);
                await onReload();
              })
            }
          />
        )}
        {secret && (
          <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-950/20 p-3">
            <p className="text-xs font-semibold text-amber-100">{t('watch.hooks.secretOnce')}</p>
            <CodeBlock title={t('watch.hooks.secret')} code={secret} />
            <p className="text-xs text-slate-300">{t('watch.hooks.verify')}</p>
            <CodeBlock title="X-RBD-Signature-256" code={'"sha256=" + hex(HMAC_SHA256(secret, X-RBD-Timestamp + "." + body))'} />
            <button type="button" onClick={() => setSecret(null)} className="text-xs text-slate-400 underline hover:text-slate-200">
              {t('watch.copied')}
            </button>
          </div>
        )}
        {webhooks.length === 0 ? (
          <p className="text-xs text-slate-400">{t('watch.hooks.empty')}</p>
        ) : (
          <ul className="space-y-1.5">
            {webhooks.map((webhook) => (
              <li key={webhook.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <p className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-200">
                    <Webhook className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                    {webhook.label}
                    <Badge>{t(`watch.hooks.kind.${webhook.kind}`)}</Badge>
                  </p>
                  <p className="wrap-anywhere font-mono text-slate-400">{webhook.maskedUrl}</p>
                  <p className="flex flex-wrap items-center gap-x-3 text-slate-400">
                    {isWebhookPaused(webhook) ? (
                      <StateText tone="warning" icon={BellOff}>
                        {t('watch.hooks.state.paused')}
                      </StateText>
                    ) : webhook.lastError !== null ? (
                      <StateText tone="bad" icon={AlertTriangle}>
                        {t('watch.hooks.state.failed')}
                      </StateText>
                    ) : webhook.lastDeliveredAt !== null ? (
                      <StateText tone="good" icon={CheckCircle2}>
                        {t('watch.hooks.state.healthy')}
                      </StateText>
                    ) : null}
                    {webhook.lastDeliveredAt === null ? (
                      t('watch.hooks.never')
                    ) : (
                      <RelativeTime at={webhook.lastDeliveredAt} label="watch.hooks.lastDelivered" />
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!isWebhookPaused(webhook) && testResult(webhook)}
                  {testButton(webhook)}
                  <Button tone="danger" icon={Trash2} disabled={busy !== null || !isManager} onClick={() => void remove(webhook)}>
                    {t('common.remove')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t('watch.hooks.deliveries')} icon={History}>
        {deliveries.length === 0 ? (
          <p className="text-xs text-slate-400">{t('watch.hooks.noDeliveries')}</p>
        ) : (
          <ul className="divide-y divide-slate-800/80 text-xs text-slate-300">
            {deliveries.map((delivery) => (
              <li key={delivery.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                <span className="text-slate-400">
                  <RelativeTime at={delivery.createdAt} />
                </span>
                <Badge>{t(`watch.event.${delivery.eventType}`)}</Badge>
                <span className="min-w-0 truncate">
                  {webhooks.find(({ id }) => id === delivery.webhookId)?.label ?? t('watch.hooks.removedDestination')}
                </span>
                <span className="sm:ml-auto">
                  {delivery.status === 'sent' ? (
                    <StateText tone="good" icon={CheckCircle2}>
                      {t('watch.hooks.sent')}
                      {delivery.httpStatus !== null && ` · HTTP ${delivery.httpStatus}`}
                    </StateText>
                  ) : (
                    <StateText tone="bad" icon={XCircle}>
                      {t('watch.hooks.failed')} · {failure({ ok: false, httpStatus: delivery.httpStatus, error: delivery.error })}
                    </StateText>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function AddWebhookForm({
  busy,
  onAdd,
  onCancel,
}: {
  busy: boolean;
  onAdd: (payload: { kind: WatchWebhookKind; url: string; label?: string }) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const [kind, setKind] = useState<WatchWebhookKind>('discord');
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onAdd({ kind, url: url.trim(), ...(label.trim() && { label: label.trim() }) });
      }}
      className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4"
    >
      <div role="group" aria-label={t('watch.hooks.type')} className="inline-flex rounded-xl border border-slate-800 bg-[#090d16] p-1">
        {(['discord', 'generic'] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={kind === option}
            onClick={() => setKind(option)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              kind === option ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            {t(`watch.hooks.kind.${option}`)}
          </button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
        <label className="text-xs font-semibold text-slate-400">
          {t('watch.hooks.label')}
          <input maxLength={WATCH_NAME_MAX} value={label} onChange={(e) => setLabel(e.target.value)} className={`mt-1 ${inputClass}`} />
        </label>
        <label className="text-xs font-semibold text-slate-400">
          URL
          <input
            type="url"
            required
            autoComplete="off"
            maxLength={2000}
            value={url}
            placeholder={kind === 'discord' ? 'https://discord.com/api/webhooks/…' : 'https://example.com/hooks/rbd'}
            onChange={(e) => setUrl(e.target.value)}
            className={`mt-1 font-mono ${inputClass}`}
          />
        </label>
      </div>
      {kind === 'discord' ? (
        <p className="text-xs text-slate-400">
          {t('watch.hooks.discordHelp')}{' '}
          <a href={discordWebhookHelp(locale)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sky-300 underline">
            {t('watch.hooks.discordHelpLink')}
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </p>
      ) : (
        <p className="text-xs text-slate-400">{t('watch.hooks.genericHelp')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" tone="primary" icon={Plus} busy={busy} disabled={!url.trim()}>
          {t('watch.hooks.addConfirm')}
        </Button>
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}
