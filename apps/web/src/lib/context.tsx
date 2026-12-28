import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { SUPPORTED_GAME_LOCALES, type GameLocaleCode } from '@rbd/catalog';
import { useI18n } from '../i18n';
import {
  getAuthMe,
  getHumanStatus,
  getSandboxState,
  getSandboxWsUrl,
  listPublicRulesets,
  logout as apiLogout,
  normalizeSandboxState,
  verifyHuman,
} from './api';
import { isEmbedPage } from './embed';
import { demoSandboxState, loadDemoFiles } from './demoSandbox';
import type {
  AuthMeResponse,
  HumanStatusResponse,
  PublicOrgFilterItem,
  PublicRulesetListItem,
  SandboxStateResponse,
} from './types';

const GAME_LOCALE_STORAGE_KEY = 'rbd:gameLocale';

export interface CraftTarget {
  kind: 'sandbox' | 'demo' | 'public' | 'event';
  orgSlug?: string;
  rulesetSlug?: string;
  versionTag?: string;
  eventId?: string;
  /** The killer the rules were read for, to build for the same one. */
  killerSlug?: string;
  nonce: number;
}

export interface ToastMessage {
  id: number;
  tone: 'success' | 'error' | 'info';
  text: string;
}

export interface AppContextValue {
  gameLocale: GameLocaleCode;
  setGameLocale: (next: GameLocaleCode) => void;
  human: HumanStatusResponse & { loading: boolean; backendAvailable: boolean };
  refreshHumanStatus: () => Promise<void>;
  verifyHumanToken: (token: string) => Promise<boolean>;
  /** After the server refused a report for lack of a human check. */
  markHumanRequired: () => void;
  auth: AuthMeResponse & { loading: boolean };
  refreshAuth: () => Promise<void>;
  signOut: () => Promise<void>;
  /**
   * `active` is true only for a local sandbox server. Without one, `/sandbox` can start the
   * in-browser review demo instead: then `mode` is `'demo'` and `state` holds the edited sample.
   */
  sandbox: SandboxStatus;
  refreshSandbox: () => Promise<void>;
  startDemoSandbox: () => Promise<void>;
  publicRulesets: PublicRulesetListItem[];
  publicOrgs: PublicOrgFilterItem[];
  publicRulesetsLoading: boolean;
  /** Loads the list anew, past the browser's cached copy, so that a change just made shows. */
  refreshPublicRulesets: () => Promise<void>;
  craftTarget: CraftTarget | null;
  setCraftTarget: (target: Omit<CraftTarget, 'nonce'>) => void;
  clearCraftTarget: () => void;
  toast: ToastMessage | null;
  showToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export interface SandboxStatus {
  active: boolean;
  mode: 'live' | 'demo' | null;
  loading: boolean;
  wsConnected: boolean;
  state: SandboxStateResponse | null;
  error: string | null;
}

const AppContext = createContext<AppContextValue | null>(null);

/** An embed shows the game in the language of its texts, whatever the visitor chose for the site. */
export function detectInitialGameLocale(uiLocale: string): GameLocaleCode {
  if (typeof window !== 'undefined' && !isEmbedPage()) {
    try {
      const saved = window.localStorage.getItem(GAME_LOCALE_STORAGE_KEY);
      if (saved && (SUPPORTED_GAME_LOCALES as readonly string[]).includes(saved)) {
        return saved as GameLocaleCode;
      }
    } catch {
      // ignore
    }
  }
  if ((SUPPORTED_GAME_LOCALES as readonly string[]).includes(uiLocale)) {
    return uiLocale as GameLocaleCode;
  }
  return 'en';
}

export function AppProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { locale: uiLocale } = useI18n();
  const [gameLocale, setGameLocaleState] = useState<GameLocaleCode>(() =>
    detectInitialGameLocale(uiLocale),
  );
  const [userCustomizedGameLocale, setUserCustomizedGameLocale] = useState<boolean>(() => {
    if (typeof window === 'undefined' || isEmbedPage()) return false;
    try {
      return Boolean(window.localStorage.getItem(GAME_LOCALE_STORAGE_KEY));
    } catch {
      return false;
    }
  });

  // Sync game locale with UI locale unless user explicitly chose a separate game language.
  useEffect(() => {
    if (!userCustomizedGameLocale && (SUPPORTED_GAME_LOCALES as readonly string[]).includes(uiLocale)) {
      setGameLocaleState(uiLocale as GameLocaleCode);
    }
  }, [uiLocale, userCustomizedGameLocale]);

  const setGameLocale = useCallback((next: GameLocaleCode) => {
    setGameLocaleState(next);
    setUserCustomizedGameLocale(true);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(GAME_LOCALE_STORAGE_KEY, next);
      } catch {
        // ignore
      }
    }
  }, []);

  const [human, setHuman] = useState<HumanStatusResponse & { loading: boolean; backendAvailable: boolean }>({
    verified: false,
    siteKey: '',
    loading: true,
    backendAvailable: true,
  });

  const [auth, setAuth] = useState<AuthMeResponse & { loading: boolean }>({
    authenticated: false,
    user: null,
    memberships: [],
    pendingRequests: [],
    devAuthEnabled: false,
    loading: true,
  });

  const [liveSandbox, setSandbox] = useState<Omit<SandboxStatus, 'mode'>>({
    active: false,
    loading: true,
    wsConnected: false,
    state: null,
    error: null,
  });
  const [demoState, setDemoState] = useState<SandboxStateResponse | null>(null);
  const demoStartRef = useRef<Promise<void> | null>(null);

  const [publicRulesets, setPublicRulesets] = useState<PublicRulesetListItem[]>([]);
  const [publicOrgs, setPublicOrgs] = useState<PublicOrgFilterItem[]>([]);
  const [publicRulesetsLoading, setPublicRulesetsLoading] = useState(false);
  const [craftTarget, setCraftTargetState] = useState<CraftTarget | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, tone: 'success' | 'error' | 'info' = 'info') => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ id: Date.now(), tone, text });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 4000);
  }, []);

  const refreshHumanStatus = useCallback(async () => {
    try {
      const status = await getHumanStatus();
      setHuman({ ...status, loading: false, backendAvailable: true });
    } catch {
      setHuman((prev) => ({ ...prev, loading: false, backendAvailable: false }));
    }
  }, []);

  const markHumanRequired = useCallback(() => {
    // The refusal came from the server, so it is there even if the status request had failed.
    setHuman((prev) => ({ ...prev, verified: false, loading: false, backendAvailable: true }));
  }, []);

  const loadPublicRulesets = useCallback(async (cache?: RequestCache) => {
    setPublicRulesetsLoading(true);
    try {
      const { rulesets, organizations } = await listPublicRulesets({ status: 'all', cache });
      setPublicRulesets(rulesets);
      setPublicOrgs(organizations);
    } catch {
      // Keep the list as it was. The local studio has no public rulesets.
    } finally {
      setPublicRulesetsLoading(false);
    }
  }, []);
  const refreshPublicRulesets = useCallback(() => loadPublicRulesets('reload'), [loadPublicRulesets]);

  const verifyHumanToken = useCallback(
    async (token: string): Promise<boolean> => {
      const res = await verifyHuman(token);
      setHuman((prev) => ({
        ...prev,
        verified: res.verified,
        expiresAt: res.expiresAt,
        loading: false,
      }));
      return true;
    },
    [],
  );

  const refreshAuth = useCallback(async () => {
    try {
      const me = await getAuthMe();
      setAuth({ ...me, loading: false });
    } catch {
      setAuth({
        authenticated: false,
        user: null,
        memberships: [],
        pendingRequests: [],
        devAuthEnabled: false,
        loading: false,
      });
    }
  }, []);

  const signOut = useCallback(async () => {
    // After a failure the person is still logged in, and the page keeps what they typed.
    await apiLogout();
    await refreshAuth();
  }, [refreshAuth]);

  const refreshSandbox = useCallback(async () => {
    try {
      const state = await getSandboxState();
      setSandbox((prev) => ({
        ...prev,
        active: true,
        loading: false,
        state,
        error: null,
      }));
    } catch {
      setSandbox((prev) => ({
        ...prev,
        active: false,
        loading: false,
        state: null,
      }));
    }
  }, []);

  const startDemoSandbox = useCallback(async () => {
    demoStartRef.current ??= loadDemoFiles()
      .then((files) => setDemoState(demoSandboxState(files)))
      .catch((err: unknown) => {
        demoStartRef.current = null;
        throw err;
      });
    await demoStartRef.current;
  }, []);

  // A local sandbox server always wins over the demo.
  const sandbox = useMemo<SandboxStatus>(() => {
    if (liveSandbox.active || !demoState) {
      return { ...liveSandbox, mode: liveSandbox.active ? 'live' : null };
    }
    return {
      active: false,
      mode: 'demo',
      loading: liveSandbox.loading,
      wsConnected: false,
      state: demoState,
      error: null,
    };
  }, [liveSandbox, demoState]);

  // Boot fetches. An embed needs none of them, and must not use the visitor's session.
  useEffect(() => {
    if (isEmbedPage()) return;
    void refreshHumanStatus();
    void refreshAuth();
    void refreshSandbox();
    void loadPublicRulesets();
  }, [refreshHumanStatus, refreshAuth, refreshSandbox, loadPublicRulesets]);

  // Live WebSocket when sandbox backend is active
  useEffect(() => {
    if (!liveSandbox.active || typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return;
    }

    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      try {
        ws = new WebSocket(getSandboxWsUrl());
      } catch {
        return;
      }

      ws.onopen = () => {
        if (!closed) {
          setSandbox((prev) => ({ ...prev, wsConnected: true }));
        }
      };

      ws.onmessage = (event) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
          const candidate =
            parsed && typeof parsed === 'object'
              ? (parsed.state ?? parsed.payload ?? parsed.data ?? parsed)
              : null;
          if (candidate && typeof candidate === 'object' && 'diagnostics' in candidate) {
            setSandbox((prev) => ({
              ...prev,
              active: true,
              state: normalizeSandboxState(candidate),
              error: null,
            }));
          } else {
            void refreshSandbox();
          }
        } catch {
          void refreshSandbox();
        }
      };

      ws.onclose = () => {
        if (!closed) {
          setSandbox((prev) => ({ ...prev, wsConnected: false }));
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [liveSandbox.active, refreshSandbox]);

  const setCraftTarget = useCallback((target: Omit<CraftTarget, 'nonce'>) => {
    setCraftTargetState({ ...target, nonce: Date.now() });
  }, []);

  const clearCraftTarget = useCallback(() => {
    setCraftTargetState(null);
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      gameLocale,
      setGameLocale,
      human,
      refreshHumanStatus,
      verifyHumanToken,
      markHumanRequired,
      auth,
      refreshAuth,
      signOut,
      sandbox,
      refreshSandbox,
      startDemoSandbox,
      publicRulesets,
      publicOrgs,
      publicRulesetsLoading,
      refreshPublicRulesets,
      craftTarget,
      setCraftTarget,
      clearCraftTarget,
      toast,
      showToast,
    }),
    [
      gameLocale,
      setGameLocale,
      human,
      refreshHumanStatus,
      verifyHumanToken,
      markHumanRequired,
      auth,
      refreshAuth,
      signOut,
      sandbox,
      refreshSandbox,
      startDemoSandbox,
      publicRulesets,
      publicOrgs,
      publicRulesetsLoading,
      refreshPublicRulesets,
      craftTarget,
      setCraftTarget,
      clearCraftTarget,
      toast,
      showToast,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside <AppProvider>');
  }
  return ctx;
}
