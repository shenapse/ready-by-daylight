import React, { useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n';
import { CLOUDFLARE_DUMMY_TOKEN } from '../lib/api';
import { useApp } from '../lib/context';
import { humanGateMode, type HumanGateProblem } from '../lib/humanGate';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: 'dark' | 'light' | 'auto';
          callback: (token: string) => void;
          'error-callback'?: () => void;
        },
      ) => string;
      remove?: (widgetId: string) => void;
    };
  }
}

export interface HumanGateProps {
  /** Stacks the check below its text, for narrow places such as a dialog. */
  compact?: boolean;
  onVerified?: () => void;
}

const TURNSTILE_SCRIPT_ID = 'rbd-turnstile-script';

export function HumanGate({ compact = false, onVerified }: HumanGateProps): React.JSX.Element {
  const { t } = useI18n();
  const { human, verifyHumanToken, refreshHumanStatus } = useApp();
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<HumanGateProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const widgetContainerRef = useRef<HTMLDivElement | null>(null);

  const mode = humanGateMode(human, problem);
  const showsWidget = mode === 'widget' && !human.verified;

  const submitToken = async (token: string) => {
    setSubmitting(true);
    setProblem(null);
    try {
      await verifyHumanToken(token);
      onVerified?.();
    } catch {
      // A token works once, so another attempt needs a new challenge.
      setProblem('rejected');
    } finally {
      setSubmitting(false);
    }
  };

  const retry = () => {
    setProblem(null);
    setAttempt((n) => n + 1);
    if (mode === 'unavailable') void refreshHumanStatus();
  };

  useEffect(() => {
    if (!showsWidget) return;
    let cancelled = false;
    let widgetId: string | null = null;
    const fail = () => {
      if (!cancelled) setProblem('blocked');
    };

    const mountWidget = () => {
      if (cancelled || !widgetContainerRef.current) return;
      if (!window.turnstile) return fail();
      try {
        // An expired challenge renews itself.
        widgetId = window.turnstile.render(widgetContainerRef.current, {
          sitekey: human.siteKey,
          theme: 'dark',
          callback: (token) => {
            if (!cancelled) void submitToken(token);
          },
          'error-callback': fail,
        });
      } catch {
        fail();
      }
    };

    let script: HTMLScriptElement | null = null;
    const onScriptError = () => {
      // A failed script never loads again; the next attempt needs a new element.
      script?.remove();
      fail();
    };
    if (window.turnstile) {
      mountWidget();
    } else {
      script = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement('script');
        script.id = TURNSTILE_SCRIPT_ID;
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        document.head.appendChild(script);
      }
      script.addEventListener('load', mountWidget);
      script.addEventListener('error', onScriptError);
    }

    return () => {
      cancelled = true;
      script?.removeEventListener('load', mountWidget);
      script?.removeEventListener('error', onScriptError);
      if (widgetId !== null) {
        try {
          window.turnstile?.remove?.(widgetId);
        } catch {
          // ignore
        }
      }
    };
  }, [showsWidget, human.siteKey, attempt]);

  if (human.verified) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-3.5 py-2.5 text-sm text-emerald-300">
        <ShieldCheck className="h-4 w-4 shrink-0" />
        <span>{t('human.verifiedBadge')}</span>
      </div>
    );
  }

  return (
    <div
      className={`rounded-2xl border border-amber-500/35 bg-[#111623] shadow-lg shadow-black/40 ${
        compact ? 'p-4' : 'p-6'
      }`}
    >
      <div className={`flex flex-col gap-4 ${compact ? '' : 'sm:flex-row sm:items-center sm:justify-between'}`}>
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold tracking-wide text-slate-100 sm:text-base">
              {t('human.title')}
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-400 sm:text-sm">
              {t('human.description')}
            </p>
          </div>
        </div>

        <div className={`flex flex-col items-start gap-2 ${compact ? '' : 'sm:items-end'}`}>
          {mode === 'widget' ? (
            <div ref={widgetContainerRef} className="min-h-[65px]" />
          ) : mode === 'loading' ? (
            <Loader2 aria-label={t('common.loading')} className="h-5 w-5 animate-spin text-slate-400" />
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={() => (mode === 'test' ? void submitToken(CLOUDFLARE_DUMMY_TOKEN) : retry())}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-700 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : mode === 'test' ? (
                <ShieldCheck className="h-4 w-4" />
              ) : (
                <RotateCcw className="h-4 w-4" />
              )}
              {t(submitting ? 'human.verifying' : mode === 'test' ? 'human.verifyButton' : 'human.retry')}
            </button>
          )}
          {mode === 'test' && (
            <span className="text-xs font-mono text-slate-400">
              Dev Turnstile Mode (1-Click)
            </span>
          )}
        </div>
      </div>

      {(problem || mode === 'unavailable') && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 text-xs text-rose-300"
        >
          {t(`human.problem.${mode === 'unavailable' ? 'unavailable' : problem}`)}
        </p>
      )}
    </div>
  );
}
