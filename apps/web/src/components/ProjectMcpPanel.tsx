import React, { useCallback, useEffect, useState } from 'react';
import { Bot, Copy, KeyRound, Link as LinkIcon, Loader2, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { createMcpToken, listMcpTokens, revokeMcpToken } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type { CreatedMcpToken, McpAccess, McpTokenListResponse, ProjectDetail } from '../lib/types';
import { useAction } from '../lib/useAction';
import { DocsLink } from './DocsLink';
import { Notice } from './ui';

/** What an organizer pastes into an app that signs in with OAuth: only the endpoint, no secret. */
export function remoteMcpOAuthSetup(endpoint: string, serverName: string) {
  return {
    claudeCode: `claude mcp add --transport http ${serverName} ${endpoint}`,
    codex: `codex mcp add ${serverName} --url ${endpoint}\ncodex mcp login ${serverName}`,
    antigravity: `agy mcp add ${serverName} ${endpoint}`,
    gemini: `gemini mcp add --transport http ${serverName} ${endpoint}`,
  };
}

/** The commands an organizer pastes into their agent. The token is part of them, so they are shown once. */
export function remoteMcpSetup(endpoint: string, token: string, serverName: string) {
  return {
    claudeCode: `claude mcp add --transport http ${serverName} ${endpoint} \\\n  --header "Authorization: Bearer ${token}"`,
    codex: `export RBD_MCP_TOKEN="${token}"\ncodex mcp add ${serverName} --url ${endpoint} --bearer-token-env-var RBD_MCP_TOKEN`,
    antigravity: `agy mcp add --header "Authorization: Bearer ${token}" ${serverName} ${endpoint}`,
    gemini: `gemini mcp add --transport http --header "Authorization: Bearer ${token}" ${serverName} ${endpoint}`,
    json: JSON.stringify(
      { mcpServers: { [serverName]: { type: 'http', url: endpoint, headers: { Authorization: `Bearer ${token}` } } } },
      null,
      2,
    ),
  };
}

/** Text to copy elsewhere, such as a command or a secret. */
export function CodeBlock({ title, code }: { title: string; code: string }): React.JSX.Element {
  const { t } = useI18n();
  const { showToast } = useApp();
  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b0f19]">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-1.5">
        <span className="text-xs font-semibold text-slate-400">{title}</span>
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(code).then(() => showToast(t('common.copied'), 'success'))
          }
          className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800"
        >
          <Copy className="h-3 w-3" />
          {t('organizer.mcp.copy')}
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre p-3 font-mono text-xs leading-relaxed text-slate-200">{code}</pre>
    </div>
  );
}

/**
 * Project → Remote MCP: connects LLM agents to this one project. They edit its files (or only read
 * them while GitHub manages it) and never publish.
 */
export function ProjectMcpPanel({ project, canAuthor }: { project: ProjectDetail; canAuthor: boolean }): React.JSX.Element {
  const { t, locale } = useI18n();
  const { showToast } = useApp();
  const errorMessage = useErrorMessage();
  const { busy, run } = useAction();
  const readOnly = project.management === 'github';
  const [tokens, setTokens] = useState<McpTokenListResponse | null>(null);
  const [chosenAccess, setAccess] = useState<McpAccess>('edit');
  const access = readOnly ? 'read' : chosenAccess;
  const [name, setName] = useState('Claude Code');
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [created, setCreated] = useState<CreatedMcpToken | null>(null);

  const formatTime = (ms: number | null) => (ms === null ? '—' : new Date(ms).toLocaleString(locale));

  const loadTokens = useCallback(async () => {
    try {
      setTokens(await listMcpTokens(project.id));
    } catch (err) {
      showToast(errorMessage(err, t('organizer.mcp.loadFailed')), 'error');
    }
    // Switching the management or the GitHub source revokes them: load again.
  }, [project.id, project.managementEpoch, showToast, errorMessage, t]);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  const setup = created && remoteMcpSetup(created.endpoint, created.token, `rbd-${project.slug}`);
  const oauthSetup = tokens?.oauth ? remoteMcpOAuthSetup(tokens.endpoint, 'ready-by-daylight') : null;

  return (
    <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-5">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
          <Bot className="h-4 w-4 text-sky-300" />
          {t('organizer.mcp.heading')}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('organizer.mcp.description')}</p>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('organizer.mcp.noPublish')}</p>
        <div className="mt-2">
          <DocsLink page="guides/llm-authoring/" label={t('docs.llmLink')} />
        </div>
      </div>

      {readOnly && <Notice>{t('organizer.mcp.readOnlyNote')}</Notice>}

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
            <li>{t('organizer.mcp.oauthStepChatGpt')}</li>
            <li>{t('organizer.mcp.oauthStepCodex')}</li>
            <li>{t('organizer.mcp.oauthStepGemini')}</li>
            <li>{t('organizer.mcp.oauthStepConsent')}</li>
          </ol>
          <CodeBlock title="Claude Code" code={oauthSetup.claudeCode} />
          <CodeBlock title="Codex CLI" code={oauthSetup.codex} />
          <CodeBlock title="Antigravity CLI (Gemini)" code={oauthSetup.antigravity} />
          <CodeBlock title="Gemini CLI" code={oauthSetup.gemini} />
        </section>
      )}

      {/* New token */}
      <section className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-200">
          <KeyRound className="h-4 w-4 text-amber-300" />
          {t('organizer.mcp.newToken')}
        </h3>
        <p className="text-xs leading-relaxed text-slate-400">{t('organizer.mcp.tokenFallback')}</p>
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
              <option value="edit" disabled={readOnly}>{t('organizer.mcp.accessEdit')}</option>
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
          disabled={busy !== null || !canAuthor || !name.trim()}
          onClick={() =>
            void run('create', async () => {
              setCreated(await createMcpToken(project.id, { access, name: name.trim(), expiresInDays }));
              await loadTokens();
            })
          }
          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-600 disabled:opacity-50"
        >
          {busy === 'create' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
          {t('organizer.mcp.createToken')}
        </button>

        {created && setup && (
          <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-950/20 p-3">
            <p className="text-xs font-semibold text-amber-100">{t('organizer.mcp.shownOnce')}</p>
            <CodeBlock title="Claude Code" code={setup.claudeCode} />
            <CodeBlock title="Codex CLI" code={setup.codex} />
            <CodeBlock title="Antigravity CLI (Gemini)" code={setup.antigravity} />
            <CodeBlock title="Gemini CLI" code={setup.gemini} />
            <CodeBlock title={t('organizer.mcp.jsonConfig')} code={setup.json} />
            <button
              type="button"
              onClick={() => setCreated(null)}
              className="text-xs text-slate-400 underline hover:text-slate-200"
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
          <p className="text-xs text-slate-400">
            {t('organizer.mcp.endpoint')}: <span className="font-mono text-slate-300">{tokens.endpoint}</span>
          </p>
        )}
        {(tokens?.tokens ?? []).length === 0 ? (
          <p className="text-xs text-slate-400">{t('organizer.mcp.noTokens')}</p>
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
                      <span className="rounded-md border border-sky-500/40 px-1.5 py-px text-xs font-semibold text-sky-200">
                        {t('organizer.mcp.oauthBadge')}
                      </span>
                    ) : (
                      <span className="font-mono text-slate-400">{token.tokenPrefix}…</span>
                    )}
                  </p>
                  <p className="text-xs text-slate-400">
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
                      await revokeMcpToken(project.id, token.id);
                      await loadTokens();
                    }, { success: t('organizer.mcp.revoked') })
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-2.5 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-950/40 disabled:opacity-50"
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
