import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCatalog, resolveLocalizedText } from '@rbd/catalog';
import { type AnyRuleset, type PublicRulesetProjection, exportRulesetText } from '@rbd/core';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  CalendarClock,
  Check,
  Eye,
  Copy,
  Ellipsis,
  FileText,
  Flag,
  Link2,
  Loader2,
  Lock,
  Wrench,
} from 'lucide-react';
import { ActionMenu, type ActionMenuItem } from '../components/ActionMenu';
import { ReportModal } from '../components/ReportModal';
import { ContextBar } from '../components/ContextBar';
import { resolveExplorerScope, RulesetExplorerView, useExplorerState } from '../components/RulesetExplorerView';
import { RulesetPicker } from '../components/RulesetPicker';
import { useI18n } from '../i18n';
import { useErrorMessage } from '../lib/eligibility';
import {
  ApiClientError,
  getPublicEphemeralEvent,
  getPublicRuleset,
  getSharedPreview,
  publicEventExportUrl,
  publicExportUrl,
} from '../lib/api';
import { downloadText, getDemoRuleset } from '../lib/buildState';
import { mergeChangelog } from '../lib/changelog';
import { useApp } from '../lib/context';
import {
  loadRecentEvents,
  loadRecentRulesets,
  recordRecentEvent,
  recordRecentRuleset,
  removeRecentEvent,
  removeRecentRuleset,
  type RecentEventEntry,
  type RecentRulesetEntry,
} from '../lib/recentRulesets';
import { formatScopeParam, parseScopeParam } from '../lib/ruleViews';
import type {
  PublicEphemeralEventDetailResponse,
  PublicRulesetDetailResponse,
} from '../lib/types';

const SECONDARY_ACTION_CLASS =
  'hidden items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 disabled:border-slate-800 disabled:bg-[#0b0f19] disabled:text-slate-400 sm:inline-flex';

/** The unpublished version a preview link shows. */
interface PreviewDetail {
  projection: PublicRulesetProjection;
  updatedAt: number;
  expiresAt: number;
}

export function BalancingExplorerPage(): React.JSX.Element {
  const { t, locale } = useI18n();
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const {
    gameLocale,
    sandbox,
    publicRulesets,
    setCraftTarget,
    showToast,
  } = useApp();

  const catalog = getCatalog();

  const routeTarget = useRouterState({
    select: (s) => {
      const eventMatch = /^\/e\/([^/]+)$/.exec(s.location.pathname);
      if (eventMatch) {
        return {
          kind: 'event' as const,
          eventId: decodeURIComponent(eventMatch[1]!),
        };
      }
      const shared = /^\/preview\/([^/]+)$/.exec(s.location.pathname);
      if (shared) return { kind: 'shared' as const, token: decodeURIComponent(shared[1]!) };
      const match = /^\/rules\/([^/]+)\/([^/]+)$/.exec(s.location.pathname);
      if (!match) return null;
      const params = new URLSearchParams(s.location.searchStr);
      const versionTag = params.get('v')?.trim() || undefined;
      return {
        kind: 'public' as const,
        orgSlug: decodeURIComponent(match[1]!),
        rulesetSlug: decodeURIComponent(match[2]!),
        versionTag,
      };
    },
  });

  const [sourceKey, setSourceKey] = useState<string>(() => {
    if (routeTarget?.kind === 'shared') return 'preview';
    if (routeTarget?.kind === 'event') return `event:${routeTarget.eventId}`;
    if (routeTarget?.kind === 'public') return `public:${routeTarget.orgSlug}/${routeTarget.rulesetSlug}`;
    return sandbox.state?.ruleset ? 'sandbox' : 'demo';
  });
  const [publicDetail, setPublicDetail] = useState<PublicRulesetDetailResponse | null>(null);
  const [eventDetail, setEventDetail] = useState<PublicEphemeralEventDetailResponse | null>(null);
  const [preview, setPreview] = useState<PreviewDetail | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [expiredEventNotice, setExpiredEventNotice] = useState<boolean>(false);
  const [loading, setLoading] = useState(false);
  const [recentRulesets, setRecentRulesets] = useState<RecentRulesetEntry[]>(() =>
    loadRecentRulesets(),
  );
  const [recentEvents, setRecentEvents] = useState<RecentEventEntry[]>(() => loadRecentEvents());
  const [copiedLink, setCopiedLink] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const scopeParam = useRouterState({
    select: (s) => new URLSearchParams(s.location.searchStr).get('scope') ?? undefined,
  });
  const onRulesPage = useRouterState({
    select: (s) => /^\/(rules(\/|$)|e\/[^/]+$|preview\/)/.test(s.location.pathname),
  });
  // A link may name the killer or group whose rules it shows.
  const explorer = useExplorerState({ scope: parseScopeParam(scopeParam) });
  const [copiedMd, setCopiedMd] = useState(false);

  // Only the newest answer counts, so that a slow one never replaces the rules that the address names.
  const sequence = useRef(0);
  /** `/rules` alone names no ruleset, so the page picks one, until the person picks the demo. */
  const picksFirst = useRef(true);
  const loadPublic = useCallback(
    async (orgSlug: string, rulesetSlug: string, versionTag?: string) => {
      const own = ++sequence.current;
      setLoading(true);
      setExpiredEventNotice(false);
      setEventDetail(null);
      try {
        const detail = await getPublicRuleset(orgSlug, rulesetSlug, versionTag);
        if (own !== sequence.current) return;
        setPublicDetail(detail);
        setRecentRulesets(
          recordRecentRuleset({
            orgSlug: detail.org.slug,
            orgName: detail.org.name,
            rulesetSlug: detail.ruleset.slug,
            rulesetName: detail.ruleset.name,
            versionTag: detail.versionTag,
            isListed: detail.ruleset.isListed,
          }),
        );
      } catch (err) {
        if (own !== sequence.current) return;
        if (err instanceof ApiClientError && (err.status === 404 || err.status === 410)) {
          setRecentRulesets(removeRecentRuleset(orgSlug, rulesetSlug));
        }
        showToast(errorMessage(err, t('crafter.balancing.loadFailed')), 'error');
      } finally {
        if (own === sequence.current) setLoading(false);
      }
    },
    [showToast, errorMessage, t],
  );

  const loadEvent = useCallback(
    async (eventId: string) => {
      const own = ++sequence.current;
      setLoading(true);
      setExpiredEventNotice(false);
      setPublicDetail(null);
      try {
        const detail = await getPublicEphemeralEvent(eventId);
        if (own !== sequence.current) return;
        setEventDetail(detail);
        setRecentEvents(
          recordRecentEvent({
            eventId: detail.event.id,
            name: detail.event.name,
            revision: detail.event.revision,
            endsAt: detail.event.endsAt,
            purgeAt: detail.event.purgeAt,
          }),
        );
      } catch (err) {
        if (own !== sequence.current) return;
        setEventDetail(null);
        if (err instanceof ApiClientError && (err.status === 410 || err.status === 404)) {
          setRecentEvents(removeRecentEvent(eventId));
          if (err.status === 410) {
            setExpiredEventNotice(true);
            return;
          }
        }
        showToast(errorMessage(err, t('crafter.balancing.loadFailed')), 'error');
      } finally {
        if (own === sequence.current) setLoading(false);
      }
    },
    [showToast, errorMessage, t],
  );

  // Load permalink target
  const hasSandbox = useRef(false);
  hasSandbox.current = Boolean(sandbox.state?.ruleset);
  const routeKind = routeTarget?.kind;
  const routeOrgSlug = routeTarget?.kind === 'public' ? routeTarget.orgSlug : undefined;
  const routeRulesetSlug = routeTarget?.kind === 'public' ? routeTarget.rulesetSlug : undefined;
  const routeVersionTag = routeTarget?.kind === 'public' ? routeTarget.versionTag : undefined;
  const routeEventId = routeTarget?.kind === 'event' ? routeTarget.eventId : undefined;
  const sharedToken = routeTarget?.kind === 'shared' ? routeTarget.token : undefined;
  const isPreview = sharedToken !== undefined;

  // Previews are neither listed nor remembered, and the person who opens a link may not be logged in.
  useEffect(() => {
    if (sharedToken === undefined) {
      setPreview(null);
      setPreviewError(null);
      setSourceKey((key) => (key === 'preview' ? 'demo' : key));
      return;
    }
    setSourceKey('preview');
    setPublicDetail(null);
    setEventDetail(null);
    setPreview(null);
    setPreviewError(null);
    let current = true;
    setLoading(true);
    getSharedPreview(sharedToken)
      .then((detail) => {
        if (current) setPreview(detail);
      })
      .catch((err: unknown) => {
        if (!current) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setPreviewError(t('preview.gone'));
        } else setPreviewError(errorMessage(err, t('workspace.loadFailed')));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [sharedToken, errorMessage, t]);

  useEffect(() => {
    if (routeKind === undefined) {
      // Back at `/rules`: what another address named must not stay on display.
      setSourceKey((key) => (/^(public|event):/.test(key) ? (hasSandbox.current ? 'sandbox' : 'demo') : key));
      return;
    }
    picksFirst.current = true;
    if (routeKind === 'event' && routeEventId) {
      setSourceKey(`event:${routeEventId}`);
      void loadEvent(routeEventId);
      return;
    }
    if (routeKind === 'public' && routeOrgSlug && routeRulesetSlug) {
      setSourceKey(`public:${routeOrgSlug}/${routeRulesetSlug}`);
      void loadPublic(routeOrgSlug, routeRulesetSlug, routeVersionTag);
    }
  }, [
    routeKind,
    routeEventId,
    routeOrgSlug,
    routeRulesetSlug,
    routeVersionTag,
    loadEvent,
    loadPublic,
  ]);

  // Auto-select first active published ruleset once available if still on demo and sandbox isn't active
  useEffect(() => {
    if (routeOrgSlug || routeRulesetSlug || routeEventId || isPreview) return;
    if (picksFirst.current && sourceKey === 'demo' && !sandbox.active && publicRulesets.length > 0) {
      const firstActive =
        publicRulesets.find((rs) => (rs.effectiveStatus ?? 'active') === 'active') ??
        publicRulesets[0]!;
      const nextKey = `public:${firstActive.org.slug}/${firstActive.slug}`;
      setSourceKey(nextKey);
      void loadPublic(firstActive.org.slug, firstActive.slug);
    }
  }, [routeOrgSlug, routeRulesetSlug, routeEventId, isPreview, publicRulesets, sandbox.active, sourceKey, loadPublic]);

  const activeRuleset: AnyRuleset | null = useMemo(() => {
    if (sourceKey === 'sandbox') return sandbox.state?.ruleset ?? null;
    if (sourceKey === 'preview') return preview?.projection ?? null;
    if (sourceKey === 'demo') return getDemoRuleset();
    if (sourceKey.startsWith('public:')) return publicDetail?.projection ?? null;
    if (sourceKey.startsWith('event:')) return eventDetail?.projection ?? null;
    return null;
  }, [sourceKey, sandbox.state?.ruleset, publicDetail, eventDetail, preview]);

  const canDownloadZip = Boolean(activeRuleset?.visibility.allowDataDownload);

  // What is on display, which may be less than what a link asked for.
  const shownScope = useMemo(
    () => (activeRuleset ? resolveExplorerScope(activeRuleset, explorer.scope) : null),
    [activeRuleset, explorer.scope],
  );
  const shownKillerSlug = shownScope?.kind === 'killer' ? shownScope.killer?.killerSlug : undefined;

  // The address names the scope, so that a copied link opens on the same rules.
  const nextScopeParam = formatScopeParam(explorer.scope);
  useEffect(() => {
    // Leaving for another page changes the address first: that one is not ours to write to.
    if (!onRulesPage || nextScopeParam === scopeParam) return;
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, scope: nextScopeParam }),
      replace: true,
      resetScroll: false,
    } as never);
  }, [onRulesPage, nextScopeParam, scopeParam, navigate]);

  const handleSourceChange = (val: string) => {
    picksFirst.current = val !== 'demo';
    setSourceKey(val);
    setExpiredEventNotice(false);
    if (val.startsWith('public:')) {
      const [orgSlug, rulesetSlug] = val.slice('public:'.length).split('/');
      if (orgSlug && rulesetSlug) {
        void navigate({
          to: '/rules/$orgSlug/$rulesetSlug',
          params: { orgSlug, rulesetSlug },
          search: {},
        });
        if (routeOrgSlug === orgSlug && routeRulesetSlug === rulesetSlug) {
          void loadPublic(orgSlug, rulesetSlug);
        }
      }
    } else if (val.startsWith('event:')) {
      const eventId = val.slice('event:'.length);
      if (eventId) {
        void navigate({ to: '/e/$eventId', params: { eventId } });
        if (routeEventId === eventId) {
          void loadEvent(eventId);
        }
      }
    } else {
      setPublicDetail(null);
      setEventDetail(null);
      if (routeOrgSlug || routeRulesetSlug || routeEventId) {
        void navigate({ to: '/rules' });
      }
    }
  };

  const handleCopyShareLink = async () => {
    if (typeof window === 'undefined') return;
    let url: URL | null = null;
    if (sourceKey.startsWith('event:') && eventDetail) {
      url = new URL(`/e/${encodeURIComponent(eventDetail.event.id)}`, window.location.origin);
    } else if (publicDetail) {
      url = new URL(
        `/rules/${encodeURIComponent(publicDetail.org.slug)}/${encodeURIComponent(publicDetail.ruleset.slug)}`,
        window.location.origin,
      );
      if (publicDetail.isOutdated) {
        url.searchParams.set('v', publicDetail.versionTag);
      }
    }
    if (!url) return;
    if (nextScopeParam) url.searchParams.set('scope', nextScopeParam);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedLink(true);
      showToast(t('explorer.share.copied'), 'success');
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      showToast(url.toString(), 'info');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!activeRuleset) return;
    const md = exportRulesetText(activeRuleset, {
      format: 'discord_markdown',
      locale: gameLocale,
      catalog,
    });
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMd(true);
      showToast(t('common.copied'), 'success');
      window.setTimeout(() => setCopiedMd(false), 2000);
    } catch {
      downloadText(md, `${activeRuleset.slug}-rulebook.md`, 'text/markdown;charset=utf-8');
    }
  };

  const handleDownloadText = () => {
    if (!activeRuleset) return;
    const txt = exportRulesetText(activeRuleset, {
      format: 'plain_text',
      locale: gameLocale,
      catalog,
    });
    downloadText(txt, `${activeRuleset.slug}-rulebook.txt`);
  };

  const handleCraftWithThis = () => {
    // The build is for the killer whose rules were on display.
    const killerSlug = shownKillerSlug;
    if (sourceKey === 'sandbox') {
      setCraftTarget({ kind: 'sandbox', killerSlug });
      void navigate({ to: '/', search: {} });
    } else if (sourceKey === 'demo') {
      setCraftTarget({ kind: 'demo', killerSlug });
      void navigate({ to: '/', search: {} });
    } else if (sourceKey.startsWith('event:') && eventDetail) {
      setCraftTarget({ kind: 'event', eventId: eventDetail.event.id, killerSlug });
      void navigate({ to: '/e/$eventId/craft', params: { eventId: eventDetail.event.id } });
    } else if (publicDetail) {
      setCraftTarget({
        kind: 'public',
        orgSlug: publicDetail.org.slug,
        rulesetSlug: publicDetail.ruleset.slug,
        versionTag: publicDetail.versionTag,
        killerSlug,
      });
      void navigate({
        to: '/',
        search: {
          ruleset: `${publicDetail.org.slug}/${publicDetail.ruleset.slug}`,
          ...(publicDetail.isOutdated ? { v: publicDetail.versionTag } : {}),
        },
      });
    } else {
      void navigate({ to: '/', search: {} });
    }
  };

  const zipDownloadHref = useMemo(() => {
    if (!canDownloadZip) return null;
    // The studio, local or demo, only reviews: `rbd export` creates the bundle.
    if (sourceKey === 'sandbox') return null;
    if (sourceKey.startsWith('event:') && eventDetail) {
      return publicEventExportUrl(eventDetail.event.id, 'zip', gameLocale);
    }
    if (publicDetail) {
      return publicExportUrl(
        publicDetail.org.slug,
        publicDetail.ruleset.slug,
        publicDetail.versionTag,
        'zip',
        gameLocale,
      );
    }
    return null;
  }, [canDownloadZip, sourceKey, eventDetail, publicDetail, gameLocale]);

  const reportable =
    (sourceKey.startsWith('public:') && publicDetail !== null) ||
    (sourceKey.startsWith('event:') && eventDetail !== null);
  /** Buttons where there is room, a menu on phones. */
  const secondaryActions: ActionMenuItem[] = [
    {
      key: 'markdown',
      label: t('explorer.export.markdown'),
      icon: copiedMd ? Check : Copy,
      onSelect: () => void handleCopyMarkdown(),
      disabled: !activeRuleset,
    },
    {
      key: 'text',
      label: t('explorer.export.text'),
      icon: FileText,
      onSelect: handleDownloadText,
      disabled: !activeRuleset,
    },
    ...(zipDownloadHref
      ? [{ key: 'zip', label: t('explorer.export.zip'), icon: Archive, href: zipDownloadHref }]
      : reportable
        ? [
            {
              key: 'zip',
              label: t('explorer.export.zip'),
              icon: Lock,
              disabled: true,
              hint: t('explorer.export.downloadDisabled'),
            },
          ]
        : []),
    ...(reportable
      ? [{ key: 'report', label: t('report.button'), icon: Flag, onSelect: () => setReportModalOpen(true) }]
      : []),
  ];

  const changelog = useMemo(
    () =>
      mergeChangelog(
        activeRuleset?.changelog ?? [],
        publicDetail?.versionTag,
        publicDetail?.changelogMd,
      ),
    [activeRuleset, publicDetail],
  );

  const rulesetOwner =
    sourceKey.startsWith('public:') && publicDetail ? publicDetail.org.name : undefined;
  const sandboxLabel =
    sandbox.state?.ruleset &&
    `⚡ ${t(sandbox.mode === 'demo' ? 'crafter.balancing.demoSandbox' : 'crafter.balancing.sandbox')} — ${
      resolveLocalizedText(sandbox.state.ruleset.name, gameLocale) || sandbox.state.ruleset.slug
    }`;
  const demoLabel = `✨ ${t('crafter.balancing.demo')}`;
  const sourceLabel =
    sourceKey === 'sandbox'
      ? (sandboxLabel ?? '')
      : sourceKey === 'demo'
        ? demoLabel
        : sourceKey.startsWith('event:')
          ? `${t('events.temporaryPrefix')} ${
              (eventDetail && resolveLocalizedText(eventDetail.event.name, gameLocale)) ||
              sourceKey.slice('event:'.length)
            }`
          : publicDetail
            ? `${publicDetail.org.name} — ${
                resolveLocalizedText(publicDetail.ruleset.name, gameLocale) || publicDetail.ruleset.slug
              }`
            : t('common.loading');

  // A preview link shows one ruleset: there is none to choose, and no build page for it.
  const barLeading = !isPreview && (
    <>
      <RulesetPicker
        value={sourceKey}
        label={sourceLabel}
        leading={sandboxLabel ? [{ value: 'sandbox', label: sandboxLabel }] : []}
        trailing={[{ value: 'demo', label: demoLabel }]}
        recentRulesets={recentRulesets}
        recentEvents={recentEvents}
        onChange={handleSourceChange}
      />
    {sourceKey.startsWith('public:') && publicDetail && (
      <select
        aria-label={t('explorer.version')}
        value={publicDetail.versionTag}
        onChange={(e) => {
          const nextTag = e.target.value;
          void navigate({
            to: '/rules/$orgSlug/$rulesetSlug',
            params: {
              orgSlug: publicDetail.org.slug,
              rulesetSlug: publicDetail.ruleset.slug,
            },
            search: nextTag === publicDetail.latestVersionTag ? {} : { v: nextTag },
          });
          void loadPublic(
            publicDetail.org.slug,
            publicDetail.ruleset.slug,
            nextTag,
          );
        }}
        className="w-20 shrink-0 rounded-xl border border-slate-700/90 bg-[#0b0f19] px-2 py-2 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-28 sm:px-2.5"
      >
        {publicDetail.versions.map((v) => (
          <option key={v.versionTag} value={v.versionTag}>
            {v.versionTag}
          </option>
        ))}
      </select>
    )}
    </>
  );
  const barTrailing = !isPreview && (
    <button
      type="button"
      disabled={!activeRuleset}
      onClick={handleCraftWithThis}
      aria-label={t('explorer.export.craftWithThis')}
      title={t('explorer.export.craftWithThis')}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-sky-700 px-2.5 py-2 text-sm font-semibold text-white transition hover:bg-sky-600 disabled:opacity-50 lg:px-3.5"
    >
      <Wrench className="h-5 w-5 lg:h-4 lg:w-4" />
      <span className="max-lg:hidden">{t('explorer.export.craftWithThis')}</span>
    </button>
  );
  const showsRules = !loading && activeRuleset !== null;

  return (
    <div className="space-y-5">
      {/* What is on display, and what to do with all of it */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#111623] p-4 shadow-lg shadow-black/30 sm:p-5">
        {isPreview ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Eye className="h-5 w-5 text-amber-300" />
              <h1 className="text-lg font-bold text-slate-100 sm:text-xl">
                {(activeRuleset && resolveLocalizedText(activeRuleset.name, gameLocale)) || t('preview.badge')}
              </h1>
              <span className="rounded-full border border-amber-500/50 bg-amber-950/40 px-2.5 py-0.5 text-xs font-bold text-amber-200">
                {t('preview.badge')}
              </span>
            </div>
            <div role="note" className="space-y-1 rounded-xl border border-amber-500/45 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-100">
              <p className="font-bold">{t('preview.notice')}</p>
              {preview && (
                <p>
                  {t('preview.updatedAt', { date: new Date(preview.updatedAt).toLocaleString(locale) })}
                  {` · ${t('preview.expiresAt', { date: new Date(preview.expiresAt).toLocaleString(locale) })}`}
                </p>
              )}
            </div>
          </div>
        ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <BookOpen className="h-5 w-5 shrink-0 text-sky-300" />
            {/* The ruleset is what the page is about; the navigation already says where one is. */}
            <h1 className="wrap-anywhere min-w-0 text-lg font-bold text-slate-100 sm:text-xl">
              {rulesetOwner && <span className="font-medium text-slate-400">{rulesetOwner} — </span>}
              {(activeRuleset && resolveLocalizedText(activeRuleset.name, gameLocale)) ||
                t('explorer.title')}
            </h1>
            {publicDetail && sourceKey.startsWith('public:') && (
              <>
                {publicDetail.ruleset.effectiveStatus === 'archived' && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-950/40 px-2.5 py-0.5 text-xs font-semibold text-amber-200">
                    <Archive className="h-3 w-3" />
                    {t('explorer.status.archived')}
                  </span>
                )}
                {!publicDetail.ruleset.isListed && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-xs font-semibold text-slate-300">
                    <Link2 className="h-3 w-3" />
                    {t('explorer.status.unlisted')}
                  </span>
                )}
                {publicDetail.ruleset.lifecycleMode === 'event' && publicDetail.ruleset.endsAt && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-950/35 px-2.5 py-0.5 text-xs font-medium text-sky-200">
                    <CalendarClock className="h-3 w-3" />
                    {t('explorer.status.eventEnds', {
                      date: new Date(publicDetail.ruleset.endsAt).toLocaleDateString(locale),
                    })}
                  </span>
                )}
              </>
            )}
          </div>

          {/* What to do with the whole ruleset. Building with it is in the bar, next to the killer. */}
          <div className="relative flex flex-wrap items-center gap-2">
          {((sourceKey.startsWith('public:') && publicDetail) ||
            (sourceKey.startsWith('event:') && eventDetail)) && (
            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
            >
              {copiedLink ? <Check className="h-4 w-4 text-emerald-400" /> : <Link2 className="h-4 w-4" />}
              <span>{t('explorer.share.copyLink')}</span>
            </button>
          )}

          {secondaryActions.map(({ key, label, icon: Icon, onSelect, href, disabled, hint }) =>
            href ? (
              <a key={key} href={href} download className={SECONDARY_ACTION_CLASS}>
                <Icon className="h-4 w-4" />
                <span>{label}</span>
              </a>
            ) : (
              <button
                key={key}
                type="button"
                disabled={disabled}
                title={disabled ? hint : undefined}
                onClick={onSelect}
                className={SECONDARY_ACTION_CLASS}
              >
                <Icon className={`h-4 w-4 ${key === 'markdown' && copiedMd ? 'text-emerald-400' : ''}`} />
                <span>{label}</span>
              </button>
            ),
          )}
          <ActionMenu
            label={t('common.moreActions')}
            icon={Ellipsis}
            items={secondaryActions}
            className="sm:hidden"
          />
          </div>
        </div>
        )}

        {/* Outdated version warning */}
        {publicDetail?.isOutdated && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              {t('crafter.balancing.outdatedWarning', {
                current: publicDetail.versionTag,
                latest: publicDetail.latestVersionTag,
              })}
            </span>
            <button
              type="button"
              onClick={() =>
                void loadPublic(
                  publicDetail.org.slug,
                  publicDetail.ruleset.slug,
                  publicDetail.latestVersionTag,
                )
              }
              className="rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-bold text-slate-950"
            >
              {t('crafter.balancing.switchLatest', { latest: publicDetail.latestVersionTag })}
            </button>
          </div>
        )}

        {/* Temporary (unverified) event banner */}
        {sourceKey.startsWith('event:') && eventDetail && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-500/40 bg-violet-950/30 px-3.5 py-2.5 text-xs text-violet-100">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-violet-400/50 bg-violet-900/60 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-violet-200">
                {t('events.unverifiedBadge')}
              </span>
              <span>
                {eventDetail.event.effectiveStatus === 'archived'
                  ? t('events.gracePeriodNotice', {
                      purgeDate: new Date(eventDetail.event.purgeAt).toLocaleDateString(locale),
                    })
                  : t('events.activePeriodNotice', {
                      endDate: new Date(eventDetail.event.endsAt).toLocaleDateString(locale),
                    })}
              </span>
            </div>
            <span className="text-xs text-violet-300">
              {t('events.revision', { revision: eventDetail.event.revision })}
            </span>
          </div>
        )}

        {/* Active hotfix notice */}
        {activeRuleset?.hotfix && (
          <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-950/25 px-3.5 py-2 text-xs text-amber-100">
            <span className="font-bold text-amber-300">{t('hotfix.live')}</span>
            {activeRuleset.hotfix.reason && <span className="ml-2">{activeRuleset.hotfix.reason}</span>}
          </div>
        )}
      </section>

      {/* Without rules to show, the ruleset can still be changed. */}
      {!showsRules && barLeading && (
        <ContextBar label={t('explorer.scope.label')}>
          {barLeading}
          {barTrailing}
        </ContextBar>
      )}

      {loading && (
        <div className="flex items-center justify-center py-16 text-slate-400">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" />
          <span>{t('common.loading')}</span>
        </div>
      )}

      {!loading && isPreview && previewError && (
        <section role="alert" className="rounded-2xl border border-amber-500/40 bg-amber-950/25 p-8 text-center text-sm text-amber-100">
          {previewError}
        </section>
      )}

      {!loading && expiredEventNotice && (
        <section className="rounded-2xl border border-amber-500/40 bg-amber-950/25 p-8 text-center">
          <CalendarClock className="mx-auto h-10 w-10 text-amber-400" />
          <h2 className="mt-3 text-lg font-bold text-amber-100">{t('events.expiredTitle')}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-amber-200/80">
            {t('events.expiredDescription')}
          </p>
        </section>
      )}

      {!loading && activeRuleset && (
        <RulesetExplorerView
          state={explorer}
          ruleset={activeRuleset}
          changelog={changelog}
          currentVersion={publicDetail?.versionTag}
          barLeading={barLeading}
          barTrailing={barTrailing}
        />
      )}

      {reportModalOpen && sourceKey.startsWith('event:') && eventDetail && (
        <ReportModal
          targetType="ephemeral_ruleset"
          targetId={eventDetail.event.id}
          targetLabel={resolveLocalizedText(eventDetail.event.name, gameLocale) || eventDetail.event.id}
          onClose={() => setReportModalOpen(false)}
          onSubmitted={() => showToast(t('report.submitted'), 'success')}
        />
      )}

      {reportModalOpen && sourceKey.startsWith('public:') && publicDetail && (
        <ReportModal
          targetType="ruleset"
          targetId={publicDetail.ruleset.id}
          targetLabel={`${publicDetail.org.name} — ${resolveLocalizedText(publicDetail.ruleset.name, gameLocale) || publicDetail.ruleset.slug}`}
          onClose={() => setReportModalOpen(false)}
          onSubmitted={() => showToast(t('report.submitted'), 'success')}
        />
      )}
    </div>
  );
}
