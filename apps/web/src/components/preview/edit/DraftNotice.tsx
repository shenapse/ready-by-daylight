import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronRight, Undo2 } from 'lucide-react';
import { useI18n } from '../../../i18n';
import type { EditImpact } from '../../../lib/changeImpact';
import { Button } from '../../ui';

/** What has just happened to the draft. */
export interface DraftNoticeState {
  /** Tells two notices with the same text apart. */
  id: number;
  /** The edit; `null` when something else changed the draft, and there is only a `remark`. */
  label: string | null;
  undone: boolean;
  /** Of this step alone, not of everything changed so far. */
  impact?: EditImpact;
  /** What else came of it. */
  remark?: string;
}

/** Long enough to read a sentence and to reach for Undo. */
const SHOWN_MS = 8000;

export function useDraftNotice(): {
  notice: DraftNoticeState | null;
  announce: (label: string, undone?: boolean, impact?: EditImpact) => void;
  /** Adds a sentence to what is being announced, or announces it alone. */
  remark: (text: string) => void;
  dismiss: () => void;
} {
  const [notice, setNotice] = useState<DraftNoticeState | null>(null);
  const announce = useCallback(
    (label: string, undone = false, impact?: EditImpact) => setNotice((last) => ({ id: (last?.id ?? 0) + 1, label, undone, impact })),
    [],
  );
  const remark = useCallback((text: string) => setNotice((last) => (last ? { ...last, remark: text } : { id: 1, label: null, undone: true, remark: text })), []);
  const dismiss = useCallback(() => setNotice(null), []);
  return { notice, announce, remark, dismiss };
}

/** Says why the list of edits closed by itself, which would puzzle whoever was reading it. `emptied` is from `useReview`. */
export function useEmptiedRemark(emptied: number, remark: (text: string) => void): void {
  const { t } = useI18n();
  const told = useRef(0);
  useEffect(() => {
    if (told.current === emptied) return;
    told.current = emptied;
    remark(t('editor.reviewEmptied'));
  }, [emptied, remark, t]);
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
            {notice.label !== null && t(notice.undone ? 'studio.edit.notice.undone' : 'studio.edit.notice.done', { label: notice.label })}
            {notice.impact && <span className="block font-normal">{impactText(t, notice.impact)}</span>}
            {notice.remark && <span className="block font-normal">{notice.remark}</span>}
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

/** The count of changes, which opens the list of them. Easy to hit, although it takes no more room than text. */
export function ReviewLink({ onClick, short, children }: { onClick: () => void; /** For a phone. */ short?: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={onClick}
      className="-mx-1.5 -my-2.5 inline-flex items-center gap-1 rounded-lg px-1.5 py-2.5 text-left text-sky-300 underline decoration-sky-500/60 underline-offset-2 hover:bg-sky-500/10 hover:text-sky-200 active:bg-sky-500/20"
    >
      {short !== undefined && <span className="sm:hidden">{short}</span>}
      <span className={short !== undefined ? 'max-sm:hidden' : undefined}>{children}</span>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 max-sm:hidden" aria-hidden="true" />
    </button>
  );
}
