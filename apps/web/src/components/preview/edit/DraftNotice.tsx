import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Undo2 } from 'lucide-react';
import { useI18n } from '../../../i18n';
import type { EditImpact } from '../../../lib/changeImpact';
import { Button } from '../../ui';

/** What has just happened to the draft. */
export interface DraftNoticeState {
  /** Tells two notices with the same text apart. */
  id: number;
  label: string;
  undone: boolean;
  /** Of this step alone, not of everything changed so far. */
  impact?: EditImpact;
}

/** Long enough to read a sentence and to reach for Undo. */
const SHOWN_MS = 8000;

export function useDraftNotice(): {
  notice: DraftNoticeState | null;
  announce: (label: string, undone?: boolean, impact?: EditImpact) => void;
  dismiss: () => void;
} {
  const [notice, setNotice] = useState<DraftNoticeState | null>(null);
  const announce = useCallback(
    (label: string, undone = false, impact?: EditImpact) => setNotice((last) => ({ id: (last?.id ?? 0) + 1, label, undone, impact })),
    [],
  );
  const dismiss = useCallback(() => setNotice(null), []);
  return { notice, announce, dismiss };
}

function impactText(t: ReturnType<typeof useI18n>['t'], impact: EditImpact): string {
  if (impact.kind !== 'matchups') return t(`studio.edit.notice.impact.${impact.kind}`);
  const { matchups: count, banned, unbanned } = impact;
  const text = t('studio.edit.notice.impact.matchups', { count });
  return banned + unbanned > 0 ? `${text} ${t('studio.edit.notice.impact.killers', { banned, unbanned })}` : text;
}

/** Says what each edit did, right above the draft bar, so that no change goes unnoticed. */
export function DraftNotice({ notice, onUndo, onDismiss }: { notice: DraftNoticeState | null; onUndo: () => void; onDismiss: () => void }): React.JSX.Element {
  const { t } = useI18n();
  const id = notice?.id;
  useEffect(() => {
    if (id === undefined) return;
    const timer = window.setTimeout(onDismiss, SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [id, onDismiss]);
  return (
    // Always there: screen readers announce only what changes inside a region they know.
    <div role="status" className="pointer-events-none absolute inset-x-0 bottom-full flex justify-end pb-2">
      {notice && (
        <div
          key={notice.id}
          className={`draft-notice pointer-events-auto flex max-w-full items-center gap-3 rounded-xl border px-3 py-2 text-xs font-semibold shadow-xl shadow-black/60 ${
            notice.undone ? 'border-slate-600 bg-[#1a2133] text-slate-100' : 'border-amber-500/60 bg-[#2a2115] text-amber-50'
          }`}
        >
          {notice.undone ? <Undo2 className="h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />}
          <span className="wrap-anywhere min-w-0">
            {t(notice.undone ? 'studio.edit.notice.undone' : 'studio.edit.notice.done', { label: notice.label })}
            {notice.impact && <span className="block font-normal">{impactText(t, notice.impact)}</span>}
          </span>
          {!notice.undone && (
            <Button icon={Undo2} onClick={onUndo}>
              {t('studio.edit.undo')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** The count of changes, which opens the list of them. */
export function ReviewLink({ onClick, children }: { onClick: () => void; children: React.ReactNode }): React.JSX.Element {
  return (
    <button type="button" aria-haspopup="dialog" onClick={onClick} className="text-left text-sky-300 underline decoration-sky-500/60 underline-offset-2 hover:text-sky-200">
      {children}
    </button>
  );
}
