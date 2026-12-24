import React from 'react';
import { SUPPORTED_GAME_LOCALES, type GameLocaleCode } from '@rbd/catalog';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useRouterState,
} from '@tanstack/react-router';
import {
  BookOpen,
  Building2,
  FolderKanban,
  Globe,
  Languages,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { ConfirmProvider } from './components/ConfirmDialog';
import { HumanGate } from './components/HumanGate';
import { LogoMark, LogoWordmark } from './components/Logo';
import { SiteFooter } from './components/SiteFooter';
import { I18nProvider, useI18n } from './i18n';
import { AppProvider, useApp } from './lib/context';
import { parsePreviewSearch, parseTrySearch } from './lib/projectPreview';
import { AdminPage } from './pages/AdminPage';
import { BalancingExplorerPage } from './pages/BalancingExplorerPage';
import { BuildCrafterPage } from './pages/BuildCrafterPage';
import { PrivacyPage, TermsPage } from './pages/LegalPage';
import { OrganizerPage } from './pages/OrganizerPage';
import { OAuthConsentPage } from './pages/OAuthConsentPage';
import { ProjectPage } from './pages/ProjectPage';
import { ProjectPreviewPage } from './pages/ProjectPreviewPage';
import { WorkspacePage } from './pages/WorkspacePage';
import { SandboxStudioPage } from './pages/SandboxStudioPage';
import { TryPage } from './pages/TryPage';
import { SELECTED_SEGMENT } from './components/ui';

const GAME_LOCALE_LABELS: Record<GameLocaleCode, string> = {
  en: 'English (EN)',
  ja: '日本語 (JA)',
  ko: '한국어 (KO)',
  fr: 'Français (FR)',
  de: 'Deutsch (DE)',
  es: 'Español (ES)',
  'pt-BR': 'Português (PT-BR)',
  ru: 'Русский (RU)',
  pl: 'Polski (PL)',
  'zh-Hans': '简体中文 (ZH-HANS)',
  'zh-Hant': '繁體中文 (ZH-HANT)',
  it: 'Italiano (IT)',
  tr: 'Türkçe (TR)',
  th: 'ไทย (TH)',
};

function AppShell(): React.JSX.Element {
  const { locale, setLocale, t } = useI18n();
  const {
    gameLocale,
    setGameLocale,
    human,
    humanModalOpen,
    setHumanModalOpen,
    auth,
    sandbox,
    toast,
  } = useApp();

  const pathname = useRouterState({ select: (s) => s.location.pathname });

  const showSandboxNav = sandbox.active || pathname.startsWith('/sandbox');
  const showAdminNav =
    (!auth.user?.suspendedAt &&
      (auth.user?.platformRole === 'admin' || auth.user?.platformRole === 'reviewer')) ||
    pathname.startsWith('/admin');

  const navItems = [
    { to: '/' as const, label: t('nav.crafter'), icon: Wrench },
    { to: '/rules' as const, label: t('nav.explorer'), icon: BookOpen },
    ...(showSandboxNav
      ? [{ to: '/sandbox' as const, label: t('nav.sandbox'), icon: Terminal }]
      : []),
    ...(auth.authenticated || pathname.startsWith('/workspace')
      ? [{ to: '/workspace' as const, label: t('nav.workspace'), icon: FolderKanban }]
      : []),
    { to: '/organizer' as const, label: t('nav.organizer'), icon: Building2 },
    ...(showAdminNav
      ? [{ to: '/admin' as const, label: t('nav.admin'), icon: ShieldCheck }]
      : []),
  ];

  const isRouteActive = (to: string) => {
    if (to === '/') return pathname === '/' || /^\/e\/[^/]+\/craft$/.test(pathname);
    if (to === '/rules') {
      return (
        pathname === '/rules' ||
        pathname.startsWith('/rules/') ||
        /^\/e\/[^/]+$/.test(pathname)
      );
    }
    return pathname === to || pathname.startsWith(`${to}/`);
  };

  return (
    <div className="min-h-dvh bg-[#090b10] text-slate-100">
      {/* Desktop & Mobile Top Header */}
      <header className="sticky top-0 z-40 border-b border-slate-800/90 bg-[#0b0e16]/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-3 sm:px-5">
          {/* Brand */}
          <Link to="/" aria-label={t('app.title')} className="flex min-w-0 items-center gap-2.5">
            <LogoMark className="h-8 w-8 shrink-0" />
            {/* The name does not fit beside the controls on the narrowest phones. */}
            <div className="hidden min-w-0 min-[420px]:block">
              <LogoWordmark className="h-[18px] w-auto text-white" />
              <div className="hidden truncate text-xs font-medium text-slate-400 xl:block">
                {t('app.subtitle')}
              </div>
            </div>
          </Link>

          {/* Desktop Navigation (>=1024px) */}
          <nav aria-label={t('nav.label')} className="hidden shrink-0 items-center gap-1 whitespace-nowrap lg:flex">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = isRouteActive(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-xs font-semibold transition xl:px-2.5 ${
                    active
                      ? SELECTED_SEGMENT
                      : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                  }`}
                >
                  <Icon className="hidden h-3.5 w-3.5 xl:block" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Right Controls: UI Locale + Game Data Locale + Human Session Badge */}
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap sm:gap-2">
            {/* UI Language Toggle (EN / 日本語) */}
            <div
              className="inline-flex items-center rounded-lg border border-slate-800 bg-[#111623] p-0.5 text-xs font-bold"
              role="group"
              aria-label={t('nav.language')}
            >
              <button
                type="button"
                onClick={() => setLocale('en')}
                className={`rounded-md px-2 py-1 transition ${
                  locale === 'en' ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLocale('ja')}
                className={`rounded-md px-2 py-1 transition ${
                  locale === 'ja' ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                日本語
              </button>
            </div>

            {/* Game Entity Language Selector (14 official DbD locales) */}
            <label className="hidden items-center gap-1 rounded-lg border border-slate-800 bg-[#111623] px-2 py-1 text-xs text-slate-300 sm:inline-flex">
              <Globe className="h-3.5 w-3.5 text-slate-400" />
              <select
                aria-label={t('nav.gameLanguage')}
                value={gameLocale}
                onChange={(e) => setGameLocale(e.target.value as GameLocaleCode)}
                className="bg-transparent text-xs font-medium text-slate-200 focus:outline-none"
              >
                {SUPPORTED_GAME_LOCALES.map((code) => (
                  <option key={code} value={code} className="bg-[#111623] text-slate-100">
                    {GAME_LOCALE_LABELS[code]}
                  </option>
                ))}
              </select>
            </label>

            {/* Human Session Status Badge */}
            {human.backendAvailable && !sandbox.active && (
              <button
                type="button"
                onClick={() => {
                  if (!human.verified) setHumanModalOpen(true);
                }}
                title={human.verified ? t('human.verifiedBadge') : t('human.unverifiedBadge')}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-semibold transition ${
                  human.verified
                    ? 'border-emerald-500/35 bg-emerald-950/40 text-emerald-300'
                    : 'border-amber-500/45 bg-amber-950/40 text-amber-200 hover:bg-amber-900/50'
                }`}
              >
                {human.verified ? (
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
                )}
                <span className="hidden xl:inline">
                  {human.verified ? t('human.verifiedBadge') : t('human.unverifiedBadge')}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Mobile compact Game Language strip */}
        <div className="flex items-center justify-between border-t border-slate-800/60 bg-[#0a0d14] px-3 py-1 text-xs text-slate-400 sm:hidden">
          <span className="inline-flex items-center gap-1">
            <Languages className="h-3 w-3" />
            {t('nav.gameLanguage')}
          </span>
          <select
            aria-label={t('nav.gameLanguage')}
            value={gameLocale}
            onChange={(e) => setGameLocale(e.target.value as GameLocaleCode)}
            className="rounded border border-slate-800 bg-[#111623] px-1.5 py-0.5 text-xs text-slate-200"
          >
            {SUPPORTED_GAME_LOCALES.map((code) => (
              <option key={code} value={code}>
                {GAME_LOCALE_LABELS[code]}
              </option>
            ))}
          </select>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-3 py-5 pb-10 sm:px-5">
        <Outlet />
      </main>

      <SiteFooter />

      {/* Mobile Fixed Thumb-Friendly Bottom Navigation (<1024px) */}
      <nav
        aria-label={t('nav.label')}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-800/90 bg-[#0b0e16]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
      >
        <div
          className="grid"
          style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isRouteActive(item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex flex-col items-center justify-center gap-1 py-2.5 text-xs font-semibold transition ${
                  active ? 'text-sky-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="truncate px-1">{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>

      {/* Human Verification Modal (when opened from header badge) */}
      {humanModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setHumanModalOpen(false)}
        >
          <div className="relative w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setHumanModalOpen(false)}
              aria-label={t('common.close')}
              className="absolute right-3 top-3 rounded-lg p-1 text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
            <HumanGate onVerified={() => setHumanModalOpen(false)} />
          </div>
        </div>
      )}

      {/* Transient Toast */}
      {toast && (
        <div className="pointer-events-none fixed bottom-20 right-4 z-50 lg:bottom-5">
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs font-semibold shadow-xl shadow-black/60 ${
              toast.tone === 'success'
                ? 'border-emerald-500/50 bg-emerald-950/95 text-emerald-100'
                : toast.tone === 'error'
                  ? 'border-rose-500/50 bg-rose-950/95 text-rose-100'
                  : 'border-slate-700 bg-[#111623]/95 text-slate-100'
            }`}
          >
            {toast.text}
          </div>
        </div>
      )}
    </div>
  );
}

// Code-based @tanstack/react-router route tree
const rootRoute = createRootRoute({
  component: AppShell,
});

const crafterRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: (
    search: Record<string, unknown>,
  ): { ruleset?: string; v?: string; event?: string } => ({
    ruleset:
      typeof search.ruleset === 'string' && search.ruleset.trim()
        ? search.ruleset.trim()
        : undefined,
    v: typeof search.v === 'string' && search.v.trim() ? search.v.trim() : undefined,
    event:
      typeof search.event === 'string' && search.event.trim() ? search.event.trim() : undefined,
  }),
  component: BuildCrafterPage,
});

const eventExplorerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/e/$eventId',
  component: BalancingExplorerPage,
});

const eventCrafterRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/e/$eventId/craft',
  component: BuildCrafterPage,
});

const explorerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/rules',
  component: BalancingExplorerPage,
});

const explorerPermalinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/rules/$orgSlug/$rulesetSlug',
  validateSearch: (search: Record<string, unknown>): { v?: string } => ({
    v: typeof search.v === 'string' && search.v.trim() ? search.v.trim() : undefined,
  }),
  component: BalancingExplorerPage,
});

const sandboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sandbox',
  component: SandboxStudioPage,
});

/** The editor for visitors: no login, and nothing leaves the browser. */
const tryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/try',
  validateSearch: parseTrySearch,
  component: TryPage,
});

const organizerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/organizer',
  component: OrganizerPage,
});

const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace',
  component: WorkspacePage,
});

const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace/$projectId',
  component: ProjectPage,
});

const projectPreviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workspace/$projectId/preview',
  validateSearch: parsePreviewSearch,
  component: ProjectPreviewPage,
});

/** A preview link: needs no login, and is not part of the public list. */
const sharedPreviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/preview/$token',
  component: BalancingExplorerPage,
});

const oauthConsentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth/consent',
  component: OAuthConsentPage,
});

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin',
  component: AdminPage,
});

const privacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/privacy',
  component: PrivacyPage,
});

const termsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/terms',
  component: TermsPage,
});

const routeTree = rootRoute.addChildren([
  crafterRoute,
  explorerRoute,
  explorerPermalinkRoute,
  eventExplorerRoute,
  eventCrafterRoute,
  sandboxRoute,
  tryRoute,
  organizerRoute,
  workspaceRoute,
  projectRoute,
  projectPreviewRoute,
  sharedPreviewRoute,
  oauthConsentRoute,
  adminRoute,
  privacyRoute,
  termsRoute,
]);

export const router = createRouter({
  routeTree,
  defaultNotFoundComponent: BuildCrafterPage,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

export function App(): React.JSX.Element {
  return (
    <I18nProvider>
      <AppProvider>
        <ConfirmProvider>
          <RouterProvider router={router} />
        </ConfirmProvider>
      </AppProvider>
    </I18nProvider>
  );
}
