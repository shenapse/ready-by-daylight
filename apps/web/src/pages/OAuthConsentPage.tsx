import React, { useEffect, useState } from 'react';
import { AlertTriangle, Bot, Check, ExternalLink, Loader2, ShieldCheck, X } from 'lucide-react';
import { LoginPrompt } from '../components/LoginPrompt';
import { useI18n } from '../i18n';
import {
  approveOAuthRequest,
  ApiClientError,
  denyOAuthRequest,
  getOAuthRequest,
} from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type { McpAccess, OAuthRequestDetails } from '../lib/types';

const ERROR_KEYS: Record<string, string> = {
  invalid_client: 'oauth.error.invalidClient',
  invalid_redirect_uri: 'oauth.error.invalidRedirect',
  authorization_request_expired: 'oauth.error.expired',
};

/** Projects of suspended organizations cannot be connected. */
const usable = (project: OAuthRequestDetails['projects'][number]): boolean =>
  project.owner.kind === 'personal' || !project.owner.suspended;

function readSearch(): { request: string | null; error: string | null } {
  const params = new URLSearchParams(window.location.search);
  return { request: params.get('request'), error: params.get('error') };
}

/**
 * Remote MCP consent: an app (claude.ai, Claude Code, ChatGPT…) asks to connect. The logged-in person
 * chooses one project and the access to grant, sees where the browser goes
 * back to, and approves or declines. Nothing here can publish.
 */
export function OAuthConsentPage(): React.JSX.Element {
  const { t } = useI18n();
  const { auth } = useApp();
  const errorMessage = useErrorMessage();
  const [{ request, error: urlError }] = useState(readSearch);
  const [details, setDetails] = useState<OAuthRequestDetails | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState('');
  const [chosenAccess, setAccess] = useState<McpAccess>('edit');
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Never usable inside a frame; `_headers` also forbids framing.
  const framed = typeof window !== 'undefined' && window.top !== window.self;

  useEffect(() => {
    if (!request || !auth.authenticated) return;
    setLoadError(null);
    getOAuthRequest(request)
      .then((loaded) => {
        setDetails(loaded);
        setProjectId(loaded.projects.find(usable)?.id ?? '');
        setAccess(loaded.scopes.includes('edit') ? 'edit' : 'read');
      })
      .catch((err: unknown) => {
        const key = err instanceof ApiClientError ? ERROR_KEYS[err.code] : undefined;
        setLoadError(key ? t(key) : errorMessage(err, t('oauth.error.loadFailed')));
      });
  }, [request, auth.authenticated, t, errorMessage]);

  const project = details?.projects.find((item) => item.id === projectId);
  // GitHub-managed projects can only be read over MCP, and so can those of a suspended owner.
  const readOnlyKey =
    project?.management === 'github' ? 'oauth.githubReadOnly' : project?.owner.suspended ? 'oauth.ownerSuspendedReadOnly' : null;
  const canEdit = details !== null && details.scopes.includes('edit') && readOnlyKey === null;
  const access: McpAccess = canEdit ? chosenAccess : 'read';

  const finish = async (kind: 'approve' | 'deny') => {
    if (!request) return;
    setBusy(kind);
    setActionError(null);
    try {
      const { redirectTo } =
        kind === 'approve'
          ? await approveOAuthRequest({ request, projectId, access, expiresInDays })
          : await denyOAuthRequest(request);
      window.location.assign(redirectTo);
    } catch (err) {
      setActionError(errorMessage(err, t('oauth.error.actionFailed')));
      setBusy(null);
    }
  };

  const card = (children: React.ReactNode) => (
    <div className="mx-auto max-w-xl space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-6">
      <h1 className="flex items-center gap-2 text-lg font-bold text-slate-100">
        <Bot className="h-5 w-5 text-sky-300" />
        {t('oauth.heading')}
      </h1>
      {children}
    </div>
  );

  if (framed) return card(<p className="text-sm text-rose-300">{t('oauth.error.framed')}</p>);
  if (urlError || !request) {
    return card(<p className="text-sm text-rose-300">{t(ERROR_KEYS[urlError ?? ''] ?? 'oauth.error.invalidRequest')}</p>);
  }
  if (auth.loading) {
    return card(
      <p className="flex items-center gap-2 text-sm text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t('common.loading')}
      </p>,
    );
  }
  if (!auth.authenticated) {
    return card(
      <LoginPrompt message={t('oauth.loginFirst')} />,
    );
  }
  if (loadError) return card(<p className="text-sm text-rose-300">{loadError}</p>);
  if (!details) {
    return card(
      <p className="flex items-center gap-2 text-sm text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t('common.loading')}
      </p>,
    );
  }

  return card(
    <div className="space-y-4 text-sm">
      <div className="space-y-1">
        <p className="text-slate-200">
          {t('oauth.asks', { client: details.client.name })}
        </p>
        {details.client.verifiedDomain ? (
          <p className="flex items-center gap-1.5 text-xs text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            {t('oauth.verifiedDomain', { domain: details.client.verifiedDomain })}
          </p>
        ) : (
          <p className="flex items-start gap-1.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {t('oauth.unverifiedClient')}
          </p>
        )}
        {details.client.uri && (
          <a href={details.client.uri} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-sky-300 underline">
            {details.client.uri}
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs text-slate-300">
        <p>
          {t('oauth.redirectsTo')} <span className="font-mono font-semibold text-slate-100">{details.redirect.host}</span>
        </p>
        {details.redirect.loopback && <p className="mt-1 text-amber-200">{t('oauth.loopbackWarning')}</p>}
      </div>

      {details.suspended ? (
        <p className="text-rose-300">{t('oauth.error.suspended')}</p>
      ) : details.projects.length === 0 ? (
        <p className="text-rose-300">{t('oauth.noProjects')}</p>
      ) : (
        <div className="space-y-3">
          <label className="block text-xs font-semibold text-slate-400">
            {t('oauth.project')}
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-sm text-slate-100"
            >
              {details.projects.map((item) => (
                <option key={item.id} value={item.id} disabled={!usable(item)}>
                  {item.owner.kind === 'org' ? item.owner.orgName : t(item.isGuest ? 'workspace.shared' : 'workspace.personal')} — {item.name} ({item.slug})
                  {usable(item) ? '' : ` — ${t('oauth.suspendedOrg')}`}
                </option>
              ))}
            </select>
            <span className="mt-1 block font-normal text-slate-400">{t('oauth.projectHint')}</span>
          </label>
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-semibold text-slate-400">{t('organizer.mcp.access')}</legend>
            {(['edit', 'read'] as const).map((value) => (
              <label key={value} className={`flex items-start gap-2 text-xs ${value === 'edit' && !canEdit ? 'opacity-50' : ''}`}>
                <input
                  type="radio"
                  name="access"
                  value={value}
                  checked={access === value}
                  disabled={value === 'edit' && !canEdit}
                  onChange={() => setAccess(value)}
                  className="mt-0.5"
                />
                <span className="text-slate-200">
                  {value === 'edit' ? t('oauth.accessEdit') : t('oauth.accessRead')}
                  {value === 'edit' && !canEdit && (
                    <span className="text-slate-400">
                      {' '}
                      — {t(readOnlyKey ?? 'oauth.notRequested')}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </fieldset>
          <label className="block text-xs font-semibold text-slate-400">
            {t('oauth.expiresInDays', { max: String(details.maxDays) })}
            <input
              type="number"
              min={1}
              max={details.maxDays}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(Math.min(details.maxDays, Math.max(1, Number(e.target.value) || 30)))}
              className="mt-1 block w-32 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-sm text-slate-100"
            />
          </label>
        </div>
      )}

      <ul className="list-disc space-y-1 pl-5 text-xs text-slate-400">
        <li>{t('oauth.factNoPublish')}</li>
        <li>{t('oauth.factScope')}</li>
        <li>{t('oauth.factRevoke')}</li>
      </ul>

      {actionError && <p className="text-xs text-rose-300">{actionError}</p>}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy !== null || details.suspended || !project || !usable(project)}
          onClick={() => void finish('approve')}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {busy === 'approve' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          {t('oauth.approve')}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void finish('deny')}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 hover:border-slate-500 disabled:opacity-50"
        >
          {busy === 'deny' ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
          {t('oauth.deny')}
        </button>
      </div>
      <p className="text-xs text-slate-400">{t('oauth.signedInAs', { user: auth.user?.username ?? '—' })}</p>
    </div>,
  );
}
