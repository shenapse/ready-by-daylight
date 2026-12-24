import React, { createContext, useCallback, useContext, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { useDialog } from '../lib/useDialog';
import { Button } from './ui';

export interface ConfirmRequest {
  title: string;
  body?: string;
  /** What the action changes, one line each. */
  effects?: readonly ConfirmEffect[];
  /** Names the action: never just "OK". */
  confirm: string;
  /** Takes something away. */
  danger?: boolean;
}

export interface ConfirmEffect {
  text: string;
  tone?: 'bad' | 'good';
}

export type Confirm = (request: ConfirmRequest) => Promise<boolean>;

/** Without a provider nothing can be asked, so nothing is confirmed. */
const ConfirmContext = createContext<Confirm>(() => Promise.resolve(false));

/** Asks before an action with far-reaching effects. Closing the dialog in any other way means no. */
export const useConfirm = (): Confirm => useContext(ConfirmContext);

export function ConfirmProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const answer = useRef<((confirmed: boolean) => void) | null>(null);
  const settle = useCallback((confirmed: boolean) => {
    answer.current?.(confirmed);
    answer.current = null;
    setRequest(null);
  }, []);
  const confirm = useCallback<Confirm>((next) => {
    // Only one question at a time: a newer one, such as the Back button during another, replaces it.
    answer.current?.(false);
    setRequest(next);
    return new Promise((resolve) => {
      answer.current = resolve;
    });
  }, []);
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request && <ConfirmDialog request={request} onAnswer={settle} />}
    </ConfirmContext.Provider>
  );
}

const EFFECT_TONES = { bad: 'text-rose-200', good: 'text-emerald-200' } as const;

export function ConfirmDialog({ request, onAnswer }: { request: ConfirmRequest; onAnswer: (confirmed: boolean) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { title, body, effects = [], confirm, danger = false } = request;
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const cancel = useCallback(() => onAnswer(false), [onAnswer]);
  // Pressing Enter right away must not confirm.
  useDialog(panel, true, cancel, '[data-cancel]');
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs" onClick={cancel}>
      <div
        ref={panel}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        className="max-h-full w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl border border-slate-700 bg-[#111623] p-5 shadow-2xl focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={`${id}-title`} className="wrap-anywhere text-base font-bold text-slate-100">
          {title}
        </h2>
        <div id={`${id}-text`} className="space-y-3 text-sm leading-relaxed text-slate-300">
          {body && <p>{body}</p>}
          {effects.length > 0 && (
            <ul className="space-y-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
              {effects.map(({ text, tone }, index) => (
                <li key={index} className={tone && EFFECT_TONES[tone]}>
                  {text}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button data-cancel="" onClick={cancel}>
            {t('common.cancel')}
          </Button>
          <Button tone={danger ? 'danger' : 'primary'} onClick={() => onAnswer(true)}>
            {confirm}
          </Button>
        </div>
      </div>
    </div>
  );
}
