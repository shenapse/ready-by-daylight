import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Bot, Copy, KeyRound, Link as LinkIcon, Loader2, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  createMcpToken,
  discardRulesetDraft,
  getRulesetDraft,
  getRulesetDraftFiles,
  listMcpTokens,
  resetRulesetDraft,
  revokeMcpToken,
} from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type {
  CreatedMcpToken,
  McpAccess,
  McpTokenListResponse,
  RulesetDraftStatus,
} from '../lib/types';
import type { BalancingFileMap } from '@rbd/core';

export interface RemoteMcpPanelProps {
  orgSlug: string;
  /** Existing ruleset slugs of the organization. A new slug drafts a ruleset not published yet. */
  rulesetSlugs: string[];
  /** Hands the draft to the publish form, which previews and reviews it as any upload. */
  onLoadDraft: (rulesetSlug: string, files: BalancingFileMap, revision: number) => void;
}

/** What an organizer pastes into an app that signs in with OAuth: only the endpoint, no secret. */
export function remoteMcpOAuthSetup(endpoint: string, serverName: string) {
  return {
    claudeCode: `claude mcp add --transport http ${serverName} ${endpoint}`,
  };
}

/** The commands an organizer pastes into their agent. The token is part of them, so they are shown once. */
export function remoteMcpSetup(endpoint: string, token: string, serverName: string) {
  return {
    claudeCode: `claude mcp add --transport http ${serverName} ${endpoint} \\\n  --header "Authorization: Bearer ${token}"`,
    json: JSON.stringify(
      { mcpServers: { [serverName]: { type: 'http', url: endpoint, headers: { Authorization: `Bearer ${token}` } } } },
      null,
      2,
    ),
  };
}

function CodeBlock({ title, code }: { title: string; code: string }): React.JSX.Element {
  const { t } = useI18n();
  const { showToast } = useApp();
  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b0f19]">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-1.5">
        <span className="text-[11px] font-semibold text-slate-400">{title}</span>
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(code).then(() => showToast(t('common.copied'), 'success'))
          }
          className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
        >
          <Copy className="h-3 w-3" />
          {t('organizer.mcp.copy')}
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre p-3 font-mono text-[11px] leading-relaxed text-slate-200">{code}</pre>
    </div>
  );
}

/**
 * Organizer → Remote MCP: issues draft-only tokens for LLM agents and shows the shared draft they
 * edit. Publishing stays here on the website: a draft is loaded into the publish form, previewed and
 * reviewed like any upload.
 */
export function RemoteMcpPanel({ orgSlug, rulesetSlugs, onLoadDraft }: RemoteMcpPanelProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const [rulesetSlug, setRulesetSlug] = useState(rulesetSlugs[0] ?? 'season-1');
  const [tokens, setTokens] = useState<McpTokenListResponse | null>(null);
  const [draft, setDraft] = useState<RulesetDraftStatus | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [access, setAccess] = useState<McpAccess>('edit');
  const [name, setName] = useState('Claude Code');
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [created, setCreated] = useState<CreatedMcpToken | null>(null);

  const formatTime = (ms: number | null) => (ms === null ? '—' : new Date(ms).toLocaleString(locale));
  const slug = rulesetSlug.trim();

  const loadTokens = useCallback(async () => {
    try {
      setTokens(await listMcpTokens(orgSlug));
    } catch (err) {
      showToast(errorMessage(err, t('organizer.mcp.loadFailed')), 'error');
    }
  }, [orgSlug, showToast, errorMessage, t]);

  const loadDraft = useCallback(async () => {
    if (!slug) return setDraft(null);
    try {
      setDraft(await getRulesetDraft(orgSlug, slug));
    } catch (err) {
      setDraft(null);
      showToast(errorMessage(err, t('organizer.mcp.loadFailed')), 'error');
    }
  }, [orgSlug, slug, showToast, errorMessage, t]);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);
  useEffect(() => {
    setDraft(undefined);
    const timer = setTimeout(() => void loadDraft(), 250);
    return () => clearTimeout(timer);
  }, [loadDraft]);

  const run = async (key: string, action: () => Promise<unknown>, success?: string) => {
    setBusy(key);
    try {
      await action();
      if (success) showToast(success, 'success');
    } catch (err) {
      showToast(errorMessage(err, t('organizer.mcp.actionFailed')), 'error');
    } finally {
      setBusy(null);
    }
  };

  const setup = created && remoteMcpSetup(created.endpoint, created.token, `rbd-${orgSlug}-${created.mcpToken.rulesetSlug}`);
  const oauthSetup = tokens?.oauth ? remoteMcpOAuthSetup(tokens.endpoint, 'ready-by-daylight') : null;

  return (
    <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
          <Bot className="h-4 w-4 text-sky-300" />
          {t('organizer.mcp.heading')}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('organizer.mcp.description')}</p>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">{t('organizer.mcp.noPublish')}</p>
      </div>

      <div>
        <label className="mb-1 block text-xs font-semibold text-slate-400">{t('organizer.publish.rulesetSlug')}</label>
        <input
          type="text"
          value={rulesetSlug}
          onChange={(e) => setRulesetSlug(e.target.value)}
          list="remote-mcp-rulesets"
          className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100 sm:w-72"
        />
        <datalist id="remote-mcp-rulesets">
          {rulesetSlugs.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
      </div>

      {/* Draft */}
      <section className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
        <h3 className="text-sm font-bold text-slate-200">{t('organizer.mcp.draftHeading')}</h3>
        {draft === undefined ? (
          <p className="flex items-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t('common.loading')}
          </p>
        ) : draft === null ? (
          <p className="text-xs text-slate-500">{t('organizer.mcp.noDraft')}</p>
        ) : (
          <div className="space-y-2 text-xs text-slate-300">
            <p>
              {t('organizer.mcp.draftSummary', {
                revision: String(draft.revision),
                updatedAt: formatTime(draft.updatedAt),
                updatedBy: draft.updatedBy ?? '—',
                base: draft.baseVersionTag ?? t('organizer.mcp.unpublished'),
              })}
            </p>
            <p>{t('organizer.mcp.draftExpiry', { at: formatTime(draft.expiresAt) })}</p>
            <p className={draft.ok ? 'text-emerald-300' : 'text-rose-300'}>
              {t('organizer.mcp.draftDiagnostics', {
                errors: String(draft.errorCount),
                warnings: String(draft.warningCount),
              })}
              {' · '}
              {draft.hasChanges ? t('organizer.mcp.hasChanges') : t('organizer.mcp.noChanges')}
            </p>
            {draft.review &&
              draft.review.newlyAllowedCount + draft.review.relaxedComboCount + draft.review.relaxedLimitCount > 0 && (
                <p className="flex items-center gap-1.5 text-amber-200">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {t('organizer.mcp.reviewNeeded', {
                    allowed: String(draft.review.newlyAllowedCount),
                    combos: String(draft.review.relaxedComboCount),
                    limits: String(draft.review.relaxedLimitCount),
                  })}
                </p>
              )}
            {draft.behindLive && (
              <p className="text-amber-200">
                {t('organizer.mcp.behindLive', { live: draft.liveVersionTag ?? '—' })}
              </p>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                disabled={busy !== null || !draft.ok}
                onClick={() =>
                  void run('load', async () => {
                    const { files, revision } = await getRulesetDraftFiles(orgSlug, slug);
                    onLoadDraft(slug, files, revision);
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                {t('organizer.mcp.loadIntoPublish')}
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => {
                  if (!window.confirm(t('organizer.mcp.confirmReset'))) return;
                  void run('reset', async () => setDraft(await resetRulesetDraft(orgSlug, slug)), t('organizer.mcp.resetDone'));
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-500 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t('organizer.mcp.reset')}
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => {
                  if (!window.confirm(t('organizer.mcp.confirmDiscard'))) return;
                  void run('discard', async () => {
                    await discardRulesetDraft(orgSlug, slug);
                    setDraft(null);
                  }, t('organizer.mcp.discardDone'));
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-950/40 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t('organizer.mcp.discard')}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* OAuth: the standard way */}
      {oauthSetup && (
        <section className="space-y-3 rounded-xl border border-sky-500/30 bg-[#0b0f19] p-4">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-200">
            <LinkIcon className="h-4 w-4 text-sky-300" />
            {t('organizer.mcp.oauthHeading')}
          </h3>
          <p className="text-xs leading-relaxed text-slate-400">{t('organizer.mcp.oauthDescription')}</p>
          <CodeBlock title={t('organizer.mcp.oauthUrl')} code={tokens!.endpoint} />
          <ol className="list-decimal space-y-1 pl-5 text-xs leading-relaxed text-slate-300">
            <li>{t('organizer.mcp.oauthStepClaudeAi')}</li>
            <li>{t('organizer.mcp.oauthStepClaudeCode')}</li>
            <li>{t('organizer.mcp.oauthStepConsent')}</li>
          </ol>
          <CodeBlock title="Claude Code" code={oauthSetup.claudeCode} />
        </section>
      )}

      {/* New token */}
      <section className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-200">
          <KeyRound className="h-4 w-4 text-amber-300" />
          {t('organizer.mcp.newToken')}
        </h3>
        <p className="text-xs leading-relaxed text-slate-500">{t('organizer.mcp.tokenFallback')}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-xs text-slate-400">
            {t('organizer.mcp.tokenName')}
            <input
              type="text"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-700 bg-[#111623] px-3 py-2 text-xs text-slate-100"
            />
          </label>
          <label className="text-xs text-slate-400">
            {t('organizer.mcp.access')}
            <select
              value={access}
              onChange={(e) => setAccess(e.target.value as McpAccess)}
              className="mt-1 w-full rounded-xl border border-slate-700 bg-[#111623] px-3 py-2 text-xs text-slate-100"
            >
              <option value="edit">{t('organizer.mcp.accessEdit')}</option>
              <option value="read">{t('organizer.mcp.accessRead')}</option>
            </select>
          </label>
          <label className="text-xs text-slate-400">
            {t('organizer.mcp.expiresInDays')}
            <input
              type="number"
              min={1}
              max={90}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(Math.min(90, Math.max(1, Number(e.target.value) || 30)))}
              className="mt-1 w-full rounded-xl border border-slate-700 bg-[#111623] px-3 py-2 text-xs text-slate-100"
            />
          </label>
        </div>
        <button
          type="button"
          disabled={busy !== null || !slug || !name.trim()}
          onClick={() =>
            void run('create', async () => {
              setCreated(await createMcpToken(orgSlug, { rulesetSlug: slug, access, name: name.trim(), expiresInDays }));
              await loadTokens();
            })
          }
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {busy === 'create' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
          {t('organizer.mcp.createToken', { ruleset: slug || '—' })}
        </button>

        {created && setup && (
          <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-950/20 p-3">
            <p className="text-xs font-semibold text-amber-100">{t('organizer.mcp.shownOnce')}</p>
            <CodeBlock title="Claude Code" code={setup.claudeCode} />
            <CodeBlock title={t('organizer.mcp.jsonConfig')} code={setup.json} />
            <button
              type="button"
              onClick={() => setCreated(null)}
              className="text-[11px] text-slate-400 underline hover:text-slate-200"
            >
              {t('organizer.mcp.hideToken')}
            </button>
          </div>
        )}
      </section>

      {/* Tokens */}
      <section className="space-y-2">
        <h3 className="text-sm font-bold text-slate-200">{t('organizer.mcp.activeTokens')}</h3>
        {tokens?.endpoint && (
          <p className="text-[11px] text-slate-500">
            {t('organizer.mcp.endpoint')}: <span className="font-mono text-slate-300">{tokens.endpoint}</span>
          </p>
        )}
        {(tokens?.tokens ?? []).length === 0 ? (
          <p className="text-xs text-slate-500">{t('organizer.mcp.noTokens')}</p>
        ) : (
          <ul className="space-y-1.5">
            {tokens!.tokens.map((token) => (
              <li
                key={token.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-200">
                    {token.name}
                    {token.kind === 'oauth' ? (
                      <span className="rounded-md border border-sky-500/40 px-1.5 py-px text-[10px] font-semibold text-sky-200">
                        {t('organizer.mcp.oauthBadge')}
                      </span>
                    ) : (
                      <span className="font-mono text-slate-500">{token.tokenPrefix}…</span>
                    )}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    <span className="font-mono">{token.rulesetSlug}</span> ·{' '}
                    {token.access === 'edit' ? t('organizer.mcp.accessEdit') : t('organizer.mcp.accessRead')}
                    {tokens!.canManage && token.username ? ` · ${token.username}` : ''} ·{' '}
                    {t('organizer.mcp.expires', { at: formatTime(token.expiresAt) })} ·{' '}
                    {t('organizer.mcp.lastUsed', { at: formatTime(token.lastUsedAt) })}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void run(`revoke:${token.id}`, async () => {
                      await revokeMcpToken(orgSlug, token.id);
                      await loadTokens();
                    }, t('organizer.mcp.revoked'))
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-950/40 disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" />
                  {t('organizer.mcp.revoke')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
