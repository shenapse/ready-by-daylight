import { useState } from 'react';

// The short guide of the Web Editor. It follows what the person does with their own draft and changes nothing itself.

/** Edit a rule, look at what it means for each killer, read through the changes of the draft. */
export const GUIDE_STEPS = ['edit', 'impact', 'diff'] as const;
export type GuideStep = (typeof GUIDE_STEPS)[number];

/** Which steps are done. */
export type GuideProgress = Readonly<Record<GuideStep, boolean>>;

export interface GuideFacts {
  /** The draft changes a rule, by an edit of this visit or of an earlier one. */
  edited: boolean;
  /** The effect on each killer is on display. */
  impactShown: boolean;
  /** The list of the draft's changes is open. */
  diffShown: boolean;
}

export const NO_PROGRESS: GuideProgress = { edit: false, impact: false, diff: false };

/** Without a changed rule there is nothing to have looked at: undoing every edit starts over. */
export function nextProgress(last: GuideProgress, { edited, impactShown, diffShown }: GuideFacts): GuideProgress {
  const next = edited ? { edit: true, impact: last.impact || impactShown, diff: last.diff || diffShown } : NO_PROGRESS;
  return GUIDE_STEPS.every((step) => next[step] === last[step]) ? last : next;
}

export const doneCount = (progress: GuideProgress): number => GUIDE_STEPS.filter((step) => progress[step]).length;

/** The first step that is not done; `null` once all are. */
export const currentStep = (progress: GuideProgress): GuideStep | null => GUIDE_STEPS.find((step) => !progress[step]) ?? null;

/**
 * Also kept while the guide is closed, so that it opens on where the person really is.
 * It starts over with every `session`, which stands for the files that are open.
 */
export function useGuideProgress(facts: GuideFacts, session: number): GuideProgress {
  const [kept, setKept] = useState({ session, progress: NO_PROGRESS });
  const progress = nextProgress(kept.session === session ? kept.progress : NO_PROGRESS, facts);
  if (progress !== kept.progress || session !== kept.session) setKept({ session, progress });
  return progress;
}

/**
 * The list of the draft's changes. It closes for good once there is nothing to list, however that came about:
 * otherwise the next edit would open it again. While `saving`, that is because the edits are saved, not gone.
 */
export function useReview(reviewable: boolean, saving = false): {
  /** It is on display, not only asked for. */
  shown: boolean;
  setShown: (shown: boolean) => void;
  /** Counts how often it closed because nothing was left, other than by saving. */
  emptied: number;
} {
  const [open, setOpen] = useState(false);
  const [emptied, setEmptied] = useState(0);
  if (open && !reviewable) {
    setOpen(false);
    if (!saving) setEmptied(emptied + 1);
  }
  return { shown: open && reviewable, setShown: (shown) => setOpen(shown && reviewable), emptied };
}
