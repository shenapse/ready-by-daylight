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
import type { BalancingFileMap } from '@rbd/core';
import { useI18n } from '../i18n';
import {
  ApiClientError,
  getAuthMe,
  getHumanStatus,
  getSandboxState,
  getSandboxWsUrl,
  listPublicRulesets,
  logout as apiLogout,
  normalizeSandboxState,
  verifyHuman,
} from './api';
import {
  applyDemoChangesAsync,
  createWorkerDemoCompiler,
  type DemoCompileRunner,
  type DemoRestoreIssue,
  DemoSizeLimitError,
  type DemoStorageFailureReason,
  type DemoWorkspace,
  demoOverrides,
  demoSandboxState,
  isDemoPath,
  loadSampleLeague,
  readStoredDemoOverrides,
  restoreDemoWorkspace,
  snapshotDemoBaseline as snapshotDemoWorkspaceBaseline,
  storeDemoOverrides,
} from './demoSandbox';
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
  nonce: number;
}

export interface ToastMessage {
  id: number;
  tone: 'success' | 'error' | 'info';
  text: string;
}

export type DemoApplyResult =
  | { ok: true }
  | { ok: false; reason: 'timeout' | 'file_too_large' | 'total_too_large' | 'failed'; path?: string };

export interface AppContextValue {
  gameLocale: GameLocaleCode;
  setGameLocale: (next: GameLocaleCode) => void;
  human: HumanStatusResponse & { loading: boolean; backendAvailable: boolean };
  refreshHumanStatus: () => Promise<void>;
  verifyHumanToken: (token: string) => Promise<boolean>;
  markHumanRequired: () => void;
  humanModalOpen: boolean;
  setHumanModalOpen: (open: boolean) => void;
  auth: AuthMeResponse & { loading: boolean };
  refreshAuth: () => Promise<void>;
  signOut: () => Promise<void>;
  /**
   * `active` is true only for a local sandbox server. Without one, `/sandbox` can start the
   * in-browser demo instead: then `mode` is `'demo'` and `state` holds the demo workspace.
   */
  sandbox: SandboxStatus;
  refreshSandbox: () => Promise<void>;
  demoSandbox: DemoSandboxStatus | null;
  startDemoSandbox: () => Promise<void>;
  /** Keeps an unapplied edit; content equal to the applied file drops it. */
  setDemoDraft: (path: string, content: string) => void;
  getDemoDraft: (path: string) => string | undefined;
  /** Validates every draft at once in a Worker and makes them the workspace. */
  applyDemoDrafts: () => Promise<DemoApplyResult>;
  resetDemoSandbox: () => void;
  snapshotDemoBaseline: () => void;
  dismissDemoRestoreIssue: () => void;
  dismissDemoStorageWarning: () => void;
  publicRulesets: PublicRulesetListItem[];
  publicOrgs: PublicOrgFilterItem[];
  publicRulesetsLoading: boolean;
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

export interface DemoSandboxStatus {
  files: BalancingFileMap;
  /** Applied files that differ from the sample. */
  editedPaths: string[];
  /** Files with edits that have not been validated and applied yet. */
  draftPaths: string[];
  compiling: boolean;
  restoreIssue: DemoRestoreIssue | null;
  storageWarning: DemoStorageFailureReason | null;
}

const AppContext = createContext<AppContextValue | null>(null);

function detectInitialGameLocale(uiLocale: string): GameLocaleCode {
  if (typeof window !== 'undefined') {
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
    if (typeof window === 'undefined') return false;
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
  const [humanModalOpen, setHumanModalOpen] = useState(false);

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
  const [demoWorkspace, setDemoWorkspace] = useState<DemoWorkspace | null>(null);
  const [demoCompiling, setDemoCompiling] = useState(false);
  const [demoRestoreIssue, setDemoRestoreIssue] = useState<DemoRestoreIssue | null>(null);
  const [demoStorageWarning, setDemoStorageWarning] = useState<DemoStorageFailureReason | null>(
    null,
  );
  const demoCompilerRef = useRef<DemoCompileRunner | null>(null);
  const demoStartRef = useRef<Promise<void> | null>(null);
  const demoWorkspaceRef = useRef<DemoWorkspace | null>(null);
  demoWorkspaceRef.current = demoWorkspace;
  // Drafts live in a ref so typing does not re-render every consumer; only the set of drafted
  // paths is state.
  const demoDraftsRef = useRef<BalancingFileMap>({});
  const [demoDraftPaths, setDemoDraftPaths] = useState<string[]>([]);

  const getDemoCompiler = useCallback((): DemoCompileRunner => {
    demoCompilerRef.current ??= createWorkerDemoCompiler();
    return demoCompilerRef.current;
  }, []);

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
    setHuman((prev) => ({ ...prev, verified: false, loading: false }));
  }, []);

  const refreshPublicRulesets = useCallback(async () => {
    setPublicRulesetsLoading(true);
    try {
      const { rulesets, organizations } = await listPublicRulesets({ status: 'all' });
      setPublicRulesets(rulesets);
      setPublicOrgs(organizations);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        markHumanRequired();
      }
    } finally {
      setPublicRulesetsLoading(false);
    }
  }, [markHumanRequired]);

  const verifyHumanToken = useCallback(
    async (token: string): Promise<boolean> => {
      const res = await verifyHuman(token);
      setHuman((prev) => ({
        ...prev,
        verified: res.verified,
        expiresAt: res.expiresAt,
        loading: false,
      }));
      setHumanModalOpen(false);
      await refreshPublicRulesets();
      return true;
    },
    [refreshPublicRulesets],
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
    try {
      await apiLogout();
    } finally {
      await refreshAuth();
    }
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
    demoStartRef.current ??= loadSampleLeague()
      .then(async (sample) => {
        if (demoWorkspaceRef.current) return;
        const { workspace, restoreIssue } = await restoreDemoWorkspace(
          sample,
          readStoredDemoOverrides(),
          getDemoCompiler(),
        );
        setDemoWorkspace((prev) => prev ?? workspace);
        if (restoreIssue) setDemoRestoreIssue(restoreIssue);
      })
      .catch((err: unknown) => {
        demoStartRef.current = null;
        throw err;
      });
    await demoStartRef.current;
  }, [getDemoCompiler]);

  const changeDemoWorkspace = useCallback((change: (workspace: DemoWorkspace) => DemoWorkspace) => {
    setDemoWorkspace((prev) => {
      if (!prev) return prev;
      const next = change(prev);
      if (next !== prev && next.files !== prev.files) {
        const stored = storeDemoOverrides(demoOverrides(next));
        setDemoStorageWarning(stored.ok ? null : stored.reason);
      }
      return next;
    });
  }, []);

  const syncDemoDraftPaths = useCallback(() => {
    const next = Object.keys(demoDraftsRef.current).sort();
    setDemoDraftPaths((prev) =>
      prev.length === next.length && prev.every((path, i) => path === next[i]) ? prev : next,
    );
  }, []);

  const setDemoDraft = useCallback(
    (path: string, content: string) => {
      const workspace = demoWorkspaceRef.current;
      if (!workspace || !isDemoPath(workspace.sample, path)) return;
      const applied = workspace.files[path];
      if (content === applied) {
        delete demoDraftsRef.current[path];
      } else {
        demoDraftsRef.current[path] = content;
      }
      syncDemoDraftPaths();
    },
    [syncDemoDraftPaths],
  );

  const getDemoDraft = useCallback((path: string) => demoDraftsRef.current[path], []);

  const applyDemoDrafts = useCallback(async (): Promise<DemoApplyResult> => {
    const current = demoWorkspaceRef.current;
    const pending = { ...demoDraftsRef.current };
    if (!current || Object.keys(pending).length === 0) return { ok: true };

    setDemoCompiling(true);
    try {
      const next = await applyDemoChangesAsync(current, pending, getDemoCompiler());
      // Remove only the drafts we actually applied; keep edits typed while compiling.
      for (const [path, content] of Object.entries(pending)) {
        if (demoDraftsRef.current[path] === content) {
          delete demoDraftsRef.current[path];
        }
      }
      syncDemoDraftPaths();
      setDemoWorkspace(next);
      setDemoRestoreIssue(null);
      if (next.files !== current.files) {
        const stored = storeDemoOverrides(demoOverrides(next));
        setDemoStorageWarning(stored.ok ? null : stored.reason);
      }
      return { ok: true };
    } catch (error) {
      if (error instanceof DemoSizeLimitError) {
        return { ok: false, reason: error.reason, path: error.path };
      }
      if (error instanceof Error && error.name === 'DemoCompileTimeoutError') {
        return { ok: false, reason: 'timeout' };
      }
      return { ok: false, reason: 'failed' };
    } finally {
      setDemoCompiling(false);
    }
  }, [getDemoCompiler, syncDemoDraftPaths]);

  const resetDemoSandbox = useCallback(() => {
    const stored = storeDemoOverrides({});
    setDemoStorageWarning(stored.ok ? null : stored.reason);
    setDemoRestoreIssue(null);
    demoDraftsRef.current = {};
    syncDemoDraftPaths();
    const current = demoWorkspaceRef.current;
    if (!current) return;
    void restoreDemoWorkspace(current.sample, {}, getDemoCompiler())
      .then(({ workspace }) => setDemoWorkspace(workspace))
      .catch(() => setDemoWorkspace((prev) => prev));
  }, [getDemoCompiler, syncDemoDraftPaths]);

  const dismissDemoRestoreIssue = useCallback(() => setDemoRestoreIssue(null), []);
  const dismissDemoStorageWarning = useCallback(() => setDemoStorageWarning(null), []);

  const snapshotDemoBaseline = useCallback(
    () => changeDemoWorkspace(snapshotDemoWorkspaceBaseline),
    [changeDemoWorkspace],
  );

  const demoState = useMemo(
    () => (demoWorkspace ? demoSandboxState(demoWorkspace) : null),
    [demoWorkspace],
  );

  const demoSandbox = useMemo<DemoSandboxStatus | null>(
    () =>
      demoWorkspace
        ? {
            files: demoWorkspace.files,
            editedPaths: Object.keys(demoOverrides(demoWorkspace)),
            draftPaths: demoDraftPaths,
            compiling: demoCompiling,
            restoreIssue: demoRestoreIssue,
            storageWarning: demoStorageWarning,
          }
        : null,
    [demoWorkspace, demoDraftPaths, demoCompiling, demoRestoreIssue, demoStorageWarning],
  );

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

  // Boot fetches
  useEffect(() => {
    void refreshHumanStatus();
    void refreshAuth();
    void refreshSandbox();
  }, [refreshHumanStatus, refreshAuth, refreshSandbox]);

  // Fetch public rulesets once human session is active
  useEffect(() => {
    if (human.verified) {
      void refreshPublicRulesets();
    }
  }, [human.verified, refreshPublicRulesets]);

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
      humanModalOpen,
      setHumanModalOpen,
      auth,
      refreshAuth,
      signOut,
      sandbox,
      refreshSandbox,
      demoSandbox,
      startDemoSandbox,
      setDemoDraft,
      getDemoDraft,
      applyDemoDrafts,
      resetDemoSandbox,
      snapshotDemoBaseline,
      dismissDemoRestoreIssue,
      dismissDemoStorageWarning,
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
      humanModalOpen,
      auth,
      refreshAuth,
      signOut,
      sandbox,
      refreshSandbox,
      demoSandbox,
      startDemoSandbox,
      setDemoDraft,
      getDemoDraft,
      applyDemoDrafts,
      resetDemoSandbox,
      snapshotDemoBaseline,
      dismissDemoRestoreIssue,
      dismissDemoStorageWarning,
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
