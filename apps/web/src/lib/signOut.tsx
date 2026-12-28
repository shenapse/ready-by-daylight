import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { type Confirm, useConfirm } from '../components/ConfirmDialog';
import { useI18n } from '../i18n';
import { useApp } from './context';
import { useAction } from './useAction';

/** Names the input that a logout may lose, or returns `null` while there is none. */
export type SignOutGuard = () => readonly string[] | null;

export interface SignOutFlow {
  /** Returns the function that takes the guard away again. */
  guard: (atRisk: SignOutGuard) => () => void;
  /** Resolves to `false` when the person stays logged in. `onAsk` runs before a question appears. */
  signOut: (onAsk?: () => void) => Promise<boolean>;
}

/**
 * One logout at a time, whichever button started it. It asks first where input is at risk, and leaves
 * the guards alone: they go away with their page, so a failed logout is guarded as before.
 */
export function createSignOutFlow(ask: (lost: readonly string[]) => Promise<boolean>, send: () => Promise<boolean>): SignOutFlow {
  const guards = new Set<SignOutGuard>();
  let running = false;
  return {
    guard(atRisk) {
      guards.add(atRisk);
      return () => void guards.delete(atRisk);
    },
    async signOut(onAsk) {
      if (running) return false;
      running = true;
      try {
        const lost = [...guards].map((atRisk) => atRisk()).filter((labels) => labels !== null);
        if (lost.length > 0) {
          onAsk?.();
          if (!(await ask([...new Set(lost.flat())]))) return false;
        }
        return await send();
      } finally {
        running = false;
      }
    },
  };
}

export const signOutQuestion = (t: (key: string) => string, lost: readonly string[]): Parameters<Confirm>[0] => ({
  title: t('account.logoutConfirm'),
  body: t('account.logoutNote'),
  effects: lost.map((text) => ({ text })),
  confirm: t('account.logoutAnyway'),
  danger: true,
});

const SignOutContext = createContext<(SignOutFlow & { busy: boolean }) | null>(null);

export function SignOutProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n();
  const { signOut } = useApp();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  // The flow holds the guards, so it stays the same when the language changes.
  const latest = useRef({ t, signOut, confirm, run });
  latest.current = { t, signOut, confirm, run };
  const flow = useMemo(
    () =>
      createSignOutFlow(
        (lost) => latest.current.confirm(signOutQuestion(latest.current.t, lost)),
        () => latest.current.run('logout', latest.current.signOut, { success: latest.current.t('account.loggedOut') }),
      ),
    [],
  );
  const value = useMemo(() => ({ ...flow, busy: busy !== null }), [flow, busy]);
  return <SignOutContext.Provider value={value}>{children}</SignOutContext.Provider>;
}

function useSignOutContext() {
  const context = useContext(SignOutContext);
  if (!context) throw new Error('A logout needs <SignOutProvider>');
  return context;
}

/** The logout of every button: with the question, the toast and the busy state that they share. */
export function useSignOut(): Pick<SignOutFlow, 'signOut'> & { busy: boolean } {
  const { signOut, busy } = useSignOutContext();
  return { signOut, busy };
}

/** Asks before a logout while this page holds input that it may lose. */
export function useSignOutGuard(atRisk: SignOutGuard): void {
  const { guard } = useSignOutContext();
  const latest = useRef(atRisk);
  latest.current = atRisk;
  const read = useCallback(() => latest.current(), []);
  useEffect(() => guard(read), [guard, read]);
}
