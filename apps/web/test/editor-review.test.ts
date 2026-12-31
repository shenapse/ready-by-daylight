import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PreviewSearch } from '../src/lib/projectPreview.js';
import { changeTarget } from '../src/lib/projectPreview.js';
import { previewNavigation } from '../src/components/preview/context.js';
import { draftChanges } from '../src/lib/draftChanges.js';
import type { DraftOperation } from '../src/lib/draftOperations.js';
import { editOf } from '../src/lib/draftOperations.js';
import { type GuideProgress, useGuideProgress, useReview } from '../src/lib/editorGuide.js';
import { applyEdit, compileDraft, createDraft, draftFiles, redoEdit, undoEdit } from '../src/lib/projectDraft.js';
import {
  blankTrial,
  createTrial,
  decodeTrial,
  type EarlierEdits,
  earlierEdits,
  earlierEditsAfterSync,
  encodeTrial,
  hasTrialEdits,
  holdsEarlierWork,
  sampleTrial,
  startsFromSameFiles,
  type Trial,
  TRIAL_PROJECT,
} from '../src/lib/trial.js';

const ban = (slug: string) =>
  editOf(`Ban ${slug}`, [{ op: 'entityRule', args: { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: [slug] } }] as DraftOperation[]);
const edited = (trial: Trial, slug = 'iron_will'): Trial => ({ ...trial, draft: applyEdit(trial.draft, ban(slug)) });
const reset = ({ origin, draft }: Trial): Trial => ({ origin, draft: createDraft(draft.base, draft.revision) });
/** What the next visit, or another tab, reads from the browser. */
const reopened = (trial: Trial): Trial => decodeTrial(encodeTrial(trial))!;
const sample = await sampleTrial('My League');

interface Moment {
  trial: Trial;
  session?: number;
  tab?: PreviewSearch['tab'];
  /** The person opens the list of edits before the next moment. */
  opens?: boolean;
  /** The draft is being saved. */
  saving?: boolean;
}
interface Seen {
  shown: boolean;
  emptied: number;
  progress: GuideProgress;
}

/** Runs the hooks as the editor puts them together, through one moment after another. */
function play(moments: readonly Moment[]): Seen[] {
  const seen: Seen[] = [];
  function Editor() {
    const [at, setAt] = useState(0);
    const [asked, setAsked] = useState(-1);
    const { trial, session = 0, tab, opens = false, saving = false } = moments[at]!;
    const dirty = hasTrialEdits(trial);
    const review = useReview(dirty, saving);
    const progress = useGuideProgress({ edited: dirty, impactShown: tab === 'changes', diffShown: review.shown }, session);
    seen[at] = { shown: review.shown, emptied: review.emptied, progress };
    // One change per pass, so that the hooks have settled before the next moment.
    const [settled, setSettled] = useState(-1);
    if (settled !== at) setSettled(at);
    else if (opens && asked !== at) {
      setAsked(at);
      setSettled(-1);
      review.setShown(true);
    } else if (at < moments.length - 1) setAt(at + 1);
    return null;
  }
  renderToStaticMarkup(createElement(Editor));
  return seen;
}

describe('the list of edits and the guide', () => {
  const one = edited(sample);

  it('closes for good when its last edit is taken back, and the next edit does not open it', () => {
    const [open, empty, next] = play([{ trial: one, opens: true }, { trial: { ...one, draft: undoEdit(one.draft) } }, { trial: edited(sample, 'lithe') }]);
    expect(open).toMatchObject({ shown: true, emptied: 0, progress: { edit: true, diff: true } });
    expect(empty).toMatchObject({ shown: false, emptied: 1, progress: { edit: false, impact: false, diff: false } });
    expect(next).toMatchObject({ shown: false, emptied: 1, progress: { edit: true, impact: false, diff: false } });
  });

  it('does the same when everything is reset, here or in another tab', () => {
    const [, , next] = play([{ trial: one, tab: 'changes', opens: true }, { trial: reset(one) }, { trial: one }]);
    expect(next).toMatchObject({ shown: false, progress: { edit: true, impact: false, diff: false } });
  });

  it('does not count edits that were saved, or a list that was closed before', () => {
    const [, saved, next] = play([{ trial: one, opens: true }, { trial: reset(one), saving: true }, { trial: one }]);
    expect(saved).toMatchObject({ shown: false, emptied: 0 });
    expect(next).toMatchObject({ shown: false, emptied: 0 });
    expect(play([{ trial: one }, { trial: reset(one) }])[1]).toMatchObject({ shown: false, emptied: 0 });
  });

  it('is neither open nor counted when it is asked for without edits', () => {
    const [none, next] = play([{ trial: sample, opens: true }, { trial: one }]);
    expect(none).toMatchObject({ shown: false, emptied: 0 });
    expect(next).toMatchObject({ shown: false, progress: { edit: true, diff: false } });
  });

  it('starts over with other files, even when they arrive with edits already', () => {
    const other = edited(blankTrial('My League'));
    const [done, next] = play([{ trial: one, tab: 'changes' }, { trial: other, session: 1 }]);
    expect(done!.progress.impact).toBe(true);
    expect(next!.progress).toEqual({ edit: true, impact: false, diff: false });
  });
});

describe('leaving the player view', () => {
  it('happens on the way to every place, so that the steps of the guide and the list of edits lead somewhere', () => {
    const moves: Partial<PreviewSearch>[] = [];
    const go = previewNavigation((next) => moves.push(next), () => undefined);
    for (const tab of ['equipment', 'changes'] as const) go.tab(tab);
    expect(moves).toStrictEqual([
      { tab: 'equipment', mode: undefined },
      { tab: 'changes', mode: undefined },
    ]);
    const [before, after] = [sample.draft.base, draftFiles(edited(sample).draft)].map((files) => compileDraft(TRIAL_PROJECT, files).ruleset!);
    const [change] = draftChanges(before!, after!);
    expect(changeTarget(change!, after!)!.search).toHaveProperty('mode', undefined);
  });
});

describe('the note about earlier work', () => {
  const holds = (trial: Trial, earlier: EarlierEdits = earlierEdits(trial)) => holdsEarlierWork(trial, earlier);
  const zip = createTrial('zip', blankTrial('Mine').draft.base);

  it('shows for everything that the browser had kept, also a new ruleset without edits after a login', () => {
    for (const trial of [edited(sample), blankTrial('My League'), edited(blankTrial('My League')), zip]) expect(holds(reopened(trial))).toBe(true);
  });

  it('does not show for files that were opened here', () => {
    for (const trial of [sample, edited(sample), blankTrial('My League'), zip]) expect(holds(trial, null)).toBe(false);
  });

  it('goes with the last earlier edit of a sample, and does not return with new ones', () => {
    const kept = reopened(edited(sample));
    const earlier = earlierEdits(kept);
    expect(holds(reset(kept), earlier)).toBe(false);
    expect(holds(edited(reset(kept)), earlier)).toBe(false);
    const undone = { ...kept, draft: undoEdit(kept.draft) };
    expect(holds(undone, earlier)).toBe(false);
    expect(holds({ ...kept, draft: redoEdit(undone.draft) }, earlier)).toBe(true);
  });

  it('stays for the files of a person after a reset', () => {
    const kept = reopened(edited(zip));
    expect(holds(reset(kept), earlierEdits(kept))).toBe(true);
  });

  it('follows another tab: the same work goes on, other files are earlier work', () => {
    const next = reopened(edited(sample, 'lithe'));
    expect(holds(next, earlierEditsAfterSync(sample, null, next))).toBe(false);
    const kept = reopened(edited(sample));
    expect(holds(next, earlierEditsAfterSync(kept, earlierEdits(kept), next))).toBe(true);
    const other = reopened(zip);
    expect(startsFromSameFiles(sample, other)).toBe(false);
    expect(holds(other, earlierEditsAfterSync(sample, null, other))).toBe(true);
  });
});
