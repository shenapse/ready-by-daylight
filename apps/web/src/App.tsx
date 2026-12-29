import React from 'react';
import { SUPPORTED_GAME_LOCALES, type GameLocaleCode } from '@rbd/catalog';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  RouterProvider,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import {
  ArrowLeft,
  BellRing,
  BookOpen,
  Building2,
  Compass,
  ExternalLink,
  FilePenLine,
  FileText,
  FolderKanban,
  Globe,
  Languages,
  ShieldCheck,
  Terminal,
  Wrench,
} from 'lucide-react';
import { AccountMenu } from './components/AccountMenu';
import { ConfirmProvider } from './components/ConfirmDialog';
import { DevAccountSwitcher } from './components/DevAccountSwitcher';
import { LogoMark, LogoWordmark } from './components/Logo';
import { SiteFooter } from './components/SiteFooter';
import { I18nProvider, useI18n } from './i18n';
import { AppProvider, useApp } from './lib/context';
import { dialogHistory } from './lib/dialogHistory';
import { isEmbedPath, parseEmbedSearch } from './lib/embed';
import { parseGallerySearch } from './lib/gallery';
import { parseEditorSearch, parsePreviewSearch } from './lib/projectPreview';
import { SignOutProvider } from './lib/signOut';
import { docsUrl } from './lib/site';
import { AdminPage } from './pages/AdminPage';
import { BalancingExplorerPage } from './pages/BalancingExplorerPage';
import { BuildCrafterPage } from './pages/BuildCrafterPage';
import { PrivacyPage, TermsPage } from './pages/LegalPage';
import { EditorPage } from './pages/EditorPage';
import { OrganizerPage } from './pages/OrganizerPage';
import { GalleryPage, GalleryUnavailable } from './pages/GalleryPage';
import { OAuthConsentPage } from './pages/OAuthConsentPage';
import { ProjectPage } from './pages/ProjectPage';
import { ProjectPreviewPage } from './pages/ProjectPreviewPage';
import { WatchInvitePage } from './pages/WatchInvitePage';
import { parseWatchlistSearch, WatchlistPage } from './pages/WatchlistPage';
import { WatchPage } from './pages/WatchPage';
import { WorkspacePage } from './pages/WorkspacePage';
import { SandboxStudioPage } from './pages/SandboxStudioPage';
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

type NavRoute = '/' | '/rules' | '/watch' | '/workspace' | '/organizer' | '/editor' | '/sandbox' | '/admin';
type NavIcon = React.ComponentType<{ className?: string }>;
type NavItem =
  | { kind: 'route'; to: NavRoute; label: string; icon: NavIcon }
  | { kind: 'external'; href: string; label: string; icon: NavIcon };

function isAuthoringPath(pathname: string): boolean {
  return (
    pathname === '/organizer' ||
    pathname.startsWith('/organizer/') ||
    pathname === '/workspace' ||
    pathname.startsWith('/workspace/') ||
    pathname === '/editor' ||
    pathname.startsWith('/editor/') ||
    pathname === '/sandbox' ||
    pathname.startsWith('/sandbox/') ||
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/oauth' ||
    pathname.startsWith('/oauth/')
  );
}

/** Always there: screen readers only announce what changes inside it. */
function Toast(): React.JSX.Element {
  const { toast } = useApp();
  return (
    <div role="status">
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

function LanguageSwitch({ onChange }: { onChange: (locale: string) => void }): React.JSX.Element {
  const { t, locale, locales } = useI18n();
  return (
    <div
      className="inline-flex items-center rounded-lg border border-slate-800 bg-[#111623] p-0.5 text-xs font-bold"
      role="group"
      aria-label={t('nav.language')}
    >
      {locales.map(({ code, shortName }) => (
        <button
          key={code}
          type="button"
          aria-pressed={locale === code}
          onClick={() => onChange(code)}
          className={`rounded-md px-2 py-1 transition ${locale === code ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'}`}
        >
          {shortName}
        </button>
      ))}
    </div>
  );
}

function AppShell(): React.JSX.Element {
  const { locale, setLocale, t } = useI18n();
  const {
    gameLocale,
    setGameLocale,
    auth,
    sandbox,
  } = useApp();

  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const inAuthoring = isAuthoringPath(pathname);
  const authoringHome: '/workspace' | '/organizer' = auth.authenticated ? '/workspace' : '/organizer';

  const showSandboxNav = sandbox.active || pathname.startsWith('/sandbox');
  const showAdminNav =
    (!auth.user?.suspendedAt &&
      (auth.user?.platformRole === 'admin' || auth.user?.platformRole === 'reviewer')) ||
    pathname.startsWith('/admin');

  const docsNavItem: NavItem = {
    kind: 'external',
    href: docsUrl('', locale),
    label: t('nav.docs'),
    icon: FileText,
  };

  const playerNavItems: NavItem[] = [
    { kind: 'route', to: '/', label: t('nav.crafter'), icon: Wrench },
    { kind: 'route', to: '/rules', label: t('nav.explorer'), icon: BookOpen },
    { kind: 'route', to: '/watch', label: t('nav.watch'), icon: BellRing },
  ];

  const authoringDesktopNavItems: NavItem[] = auth.authenticated
    ? [
        { kind: 'route', to: '/workspace', label: t('nav.workspace'), icon: FolderKanban },
        { kind: 'route', to: '/editor', label: t('nav.editor'), icon: FilePenLine },
        { kind: 'route', to: '/organizer', label: t('nav.organizer'), icon: Building2 },
        ...(showSandboxNav
          ? [{ kind: 'route' as const, to: '/sandbox' as const, label: t('nav.sandbox'), icon: Terminal }]
          : []),
        docsNavItem,
        ...(showAdminNav
          ? [{ kind: 'route' as const, to: '/admin' as const, label: t('nav.admin'), icon: ShieldCheck }]
          : []),
      ]
    : [
        { kind: 'route', to: '/organizer', label: t('nav.guide'), icon: Compass },
        { kind: 'route', to: '/editor', label: t('nav.editor'), icon: FilePenLine },
        { kind: 'route', to: '/sandbox', label: t('nav.sandbox'), icon: Terminal },
        docsNavItem,
      ];

  // With an account, phones have no room for the Web Editor here; the projects page links to it.
  const authoringMobileNavItems: NavItem[] = auth.authenticated
    ? authoringDesktopNavItems.filter((item) => item.kind !== 'route' || item.to !== '/editor')
    : [
        { kind: 'route', to: '/organizer', label: t('nav.guide'), icon: Compass },
        { kind: 'route', to: '/editor', label: t('nav.editor'), icon: FilePenLine },
        ...(showSandboxNav
          ? [{ kind: 'route' as const, to: '/sandbox' as const, label: t('nav.sandbox'), icon: Terminal }]
          : []),
        docsNavItem,
      ];

  const desktopNavItems = inAuthoring ? authoringDesktopNavItems : playerNavItems;
  const mobileNavItems = inAuthoring ? authoringMobileNavItems : playerNavItems;

  // Six entries, for platform staff with the Review Studio open, leave no room for the name at any width.
  const crowded = desktopNavItems.length > 5;
  const wordmarkBesideNav = crowded ? 'lg:hidden' : inAuthoring ? 'lg:max-xl:hidden' : '';

  const isRouteActive = (to: NavRoute) => {
    if (to === '/') return pathname === '/' || /^\/e\/[^/]+\/craft$/.test(pathname);
    if (to === '/rules') {
      return (
        pathname === '/rules' ||
        pathname.startsWith('/rules/') ||
        /^\/e\/[^/]+$/.test(pathname) ||
        pathname.startsWith('/preview/')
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
          <Link
            to={inAuthoring ? authoringHome : '/'}
            aria-label={t('app.title')}
            className="flex min-w-0 items-center gap-2.5"
          >
            <LogoMark className="h-8 w-8 shrink-0" />
            {/* Only where the name fits beside the controls: `sm` adds the game language, `lg` the navigation. */}
            <div className={`hidden min-w-0 min-[34rem]:max-sm:block md:block ${wordmarkBesideNav}`}>
              <LogoWordmark
                className={`w-auto text-white ${inAuthoring ? 'h-[18px]' : 'h-[22px] md:h-6 lg:h-[20px] xl:h-[26px]'}`}
              />
              {inAuthoring && (
                <div className="hidden truncate text-xs font-medium text-slate-400 xl:block">
                  {t('nav.authoring')}
                </div>
              )}
            </div>
          </Link>

          {/* Desktop Navigation (>=1024px) */}
          <nav aria-label={t('nav.label')} className="hidden shrink-0 items-center gap-1 whitespace-nowrap lg:flex">
            {desktopNavItems.map((item) => {
              const Icon = item.icon;
              if (item.kind === 'external') {
                return (
                  <a
                    key={item.href}
                    href={item.href}
                    className="inline-flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-xs font-semibold text-slate-400 transition hover:bg-slate-800/70 hover:text-slate-100 xl:px-2.5"
                  >
                    <Icon className="hidden h-3.5 w-3.5 xl:block" />
                    <span>{item.label}</span>
                    <ExternalLink className="h-3 w-3 opacity-65" aria-hidden="true" />
                  </a>
                );
              }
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

          {/* Right Controls: View Switch + UI Locale + Game Data Locale + Account */}
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap sm:gap-2">
            {/* Switch between Player View and Authoring View */}
            {inAuthoring ? (
              <Link
                to="/"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/90 bg-[#111623] px-2 py-1 text-xs font-semibold text-slate-300 transition hover:border-sky-500/60 hover:text-white"
              >
                <ArrowLeft className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                <span className={crowded ? 'lg:max-xl:sr-only' : ''}>{t('nav.playerView')}</span>
              </Link>
            ) : (
              <Link
                to={authoringHome}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/90 bg-[#111623] px-2 py-1 text-xs font-semibold text-slate-300 transition hover:border-sky-500/60 hover:text-white"
              >
                <FilePenLine className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                <span>{t('nav.authoring')}</span>
              </Link>
            )}

            <LanguageSwitch onChange={setLocale} />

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

            <AccountMenu />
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

      <SiteFooter inAuthoring={inAuthoring} />

      {/* Mobile Fixed Thumb-Friendly Bottom Navigation (<1024px) */}
      <nav
        aria-label={t('nav.label')}
        className="bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-slate-800/90 bg-[#0b0e16]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
      >
        <div
          className="grid"
          style={{ gridTemplateColumns: `repeat(${mobileNavItems.length}, minmax(0, 1fr))` }}
        >
          {mobileNavItems.map((item) => {
            const Icon = item.icon;
            if (item.kind === 'external') {
              return (
                <a
                  key={item.href}
                  href={item.href}
                  className="flex flex-col items-center justify-center gap-1 py-2.5 text-xs font-semibold text-slate-400 transition hover:text-slate-200"
                >
                  <Icon className="h-5 w-5" />
                  <span className="truncate px-1">{item.label}</span>
                </a>
              );
            }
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

      <DevAccountSwitcher />

      <Toast />
    </div>
  );
}

/** Asks the Crafter to offer saving its build to a watchlist, as after the login for it. */
const watchSaveSearch = (search: Record<string, unknown>): { watchSave?: 1 } => ({
  watchSave: String(search.watchSave) === '1' ? 1 : undefined,
});

/**
 * What another website shows in a frame: the gallery alone, without the site's navigation or a login.
 * An unknown address below `/embed/` must not fall back to the Build Crafter there.
 */
function EmbedShell(): React.JSX.Element {
  const isKnown = useRouterState({ select: (s) => s.matches.some(({ routeId }) => routeId === '/embed/gallery/$galleryId') });
  const { setLocale } = useI18n();
  const navigate = useNavigate();
  const choose = (lang: string) => {
    setLocale(lang);
    // Kept in the address of the frame only, for when it is loaded again.
    if (isKnown) void navigate({ to: '.', search: (view: Record<string, unknown>) => ({ ...view, lang }), replace: true, resetScroll: false });
  };
  return (
    <div className="min-h-dvh bg-[#090b10] p-3 text-slate-100 sm:p-4">
      <div className="mb-3 flex justify-end">
        <LanguageSwitch onChange={choose} />
      </div>
      {isKnown ? <Outlet /> : <GalleryUnavailable />}
      <Toast />
    </div>
  );
}

function Root(): React.JSX.Element {
  const isEmbed = useRouterState({ select: (s) => isEmbedPath(s.location.pathname) });
  return isEmbed ? <EmbedShell /> : <AppShell />;
}

// Code-based @tanstack/react-router route tree
const rootRoute = createRootRoute({
  component: Root,
});

const crafterRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    ruleset?: string;
    v?: string;
    event?: string;
    watch?: string;
    build?: string;
    watchSave?: 1;
    gallery?: string;
    sheet?: string;
  } => ({
    ruleset:
      typeof search.ruleset === 'string' && search.ruleset.trim()
        ? search.ruleset.trim()
        : undefined,
    v: typeof search.v === 'string' && search.v.trim() ? search.v.trim() : undefined,
    event:
      typeof search.event === 'string' && search.event.trim() ? search.event.trim() : undefined,
    // The watched build to fix. Notifications link here.
    watch: typeof search.watch === 'string' && search.watch.trim() ? search.watch.trim() : undefined,
    build: typeof search.build === 'string' && search.build.trim() ? search.build.trim() : undefined,
    ...watchSaveSearch(search),
    // The published sheet to open a copy of.
    gallery: typeof search.gallery === 'string' && search.gallery.trim() ? search.gallery.trim() : undefined,
    sheet: typeof search.sheet === 'string' && search.sheet.trim() ? search.sheet.trim() : undefined,
  }),
  component: BuildCrafterPage,
});

/** Whose rules a link to the rules page opens on. */
const scopeSearch = (search: Record<string, unknown>): { scope?: string } => ({
  scope: typeof search.scope === 'string' && search.scope.trim() ? search.scope.trim() : undefined,
});

const eventExplorerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/e/$eventId',
  validateSearch: scopeSearch,
  component: BalancingExplorerPage,
});

const eventCrafterRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/e/$eventId/craft',
  validateSearch: watchSaveSearch,
  component: BuildCrafterPage,
});

const explorerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/rules',
  validateSearch: scopeSearch,
  component: BalancingExplorerPage,
});

const explorerPermalinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/rules/$orgSlug/$rulesetSlug',
  validateSearch: (search: Record<string, unknown>): { v?: string; scope?: string } => ({
    v: typeof search.v === 'string' && search.v.trim() ? search.v.trim() : undefined,
    ...scopeSearch(search),
  }),
  component: BalancingExplorerPage,
});

const sandboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sandbox',
  component: SandboxStudioPage,
});

/** The Web Editor: no login, and nothing leaves the browser. */
const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/editor',
  validateSearch: parseEditorSearch,
  component: EditorPage,
});

/** The former address of the Web Editor, which bookmarks and logins under way still lead to. */
const tryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/try',
  validateSearch: parseEditorSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/editor', search, replace: true });
  },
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
  validateSearch: scopeSearch,
  component: BalancingExplorerPage,
});

/** A published gallery: needs no login, and nothing on the site lists it. */
const galleryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/gallery/$galleryId',
  validateSearch: parseGallerySearch,
  component: GalleryPage,
});

/** The same for a frame on another website. `public/_headers` allows framing for this path only. */
const galleryEmbedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/embed/gallery/$galleryId',
  validateSearch: (search: Record<string, unknown>) => ({ ...parseGallerySearch(search), ...parseEmbedSearch(search) }),
  component: () => <GalleryPage embed />,
});

const watchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/watch',
  component: WatchPage,
});

const watchlistRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/watch/$listId',
  validateSearch: parseWatchlistSearch,
  component: WatchlistPage,
});

const watchInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/watch/invite/$token',
  component: WatchInvitePage,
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
  editorRoute,
  tryRoute,
  organizerRoute,
  workspaceRoute,
  projectRoute,
  projectPreviewRoute,
  sharedPreviewRoute,
  galleryRoute,
  galleryEmbedRoute,
  watchRoute,
  watchlistRoute,
  watchInviteRoute,
  oauthConsentRoute,
  adminRoute,
  privacyRoute,
  termsRoute,
]);

export const router = createRouter({
  routeTree,
  ...(dialogHistory && { history: dialogHistory.history }),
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
          <SignOutProvider>
            <RouterProvider router={router} />
          </SignOutProvider>
        </ConfirmProvider>
      </AppProvider>
    </I18nProvider>
  );
}
