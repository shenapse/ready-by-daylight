import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { Dialog } from './Dialog';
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

/** What an action changes, one line each. */
export function EffectList({ effects }: { effects: readonly ConfirmEffect[] }): React.JSX.Element | null {
  if (effects.length === 0) return null;
  return (
    <ul className="space-y-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
      {effects.map(({ text, tone }, index) => (
        <li key={index} className={tone && EFFECT_TONES[tone]}>
          {text}
        </li>
      ))}
    </ul>
  );
}

export function ConfirmDialog({ request, onAnswer }: { request: ConfirmRequest; onAnswer: (confirmed: boolean) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { title, body, effects = [], confirm, danger = false } = request;
  const cancel = () => onAnswer(false);
  return (
    <Dialog
      role="alertdialog"
      title={title}
      onClose={cancel}
      // Pressing Enter right away must not confirm.
      initialFocus="[data-cancel]"
      footer={
        <>
          <Button data-cancel="" onClick={cancel}>
            {t('common.cancel')}
          </Button>
          <Button tone={danger ? 'danger' : 'primary'} onClick={() => onAnswer(true)}>
            {confirm}
          </Button>
        </>
      }
    >
      {body && <p>{body}</p>}
      <EffectList effects={effects} />
    </Dialog>
  );
}
