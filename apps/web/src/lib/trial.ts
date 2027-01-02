import { type BalancingFileMap, createStarterWorkspace, mutateManifest, SAFE_SLUG } from '@rbd/core';
import { decodeDraft, encodeDraft, isRecord, type StoredDraft } from './draftStorage';
import { compileDraft, createDraft, draftFiles, draftPreview, type DraftProject, type FileMutation, isDirty, type ProjectDraft, sameFiles } from './projectDraft';
import { slugFromName } from './projects';
import { sampleStarterFiles } from './starters';
import type { ProjectDetail, ProjectPreviewResponse } from './types';

// Editing without an account (`/editor`). The files stay in this browser until the person creates a
// project from them.

const TRIAL_ORIGINS = ['sample', 'blank', 'zip'] as const;
export type TrialOrigin = (typeof TRIAL_ORIGINS)[number];

export interface Trial {
  origin: TrialOrigin;
  draft: ProjectDraft;
}

export const TRIAL_STORAGE_KEY = 'rbd:trialDraft';

/** Stands in for the project that the preview expects; nothing on the server corresponds to it. */
export const TRIAL_PROJECT = {
  id: 'trial',
  slug: 'trial',
  name: '',
  owner: { kind: 'personal' },
  management: 'rbd',
  revision: 1,
  sourceErrorCode: null,
  published: null,
  events: [],
  liveEvents: [],
} as unknown as ProjectDetail;

export const createTrial = (origin: TrialOrigin, files: BalancingFileMap): Trial => ({ origin, draft: createDraft(files, 1) });

export const sampleTrial = async (name: string): Promise<Trial> => createTrial('sample', await sampleStarterFiles(name));

/** The small starter ruleset under the given name. */
export function blankTrial(name: string): Trial {
  const slug = slugFromName(name);
  return createTrial('blank', createStarterWorkspace({ name, ...(SAFE_SLUG.test(slug) && { slug }) }));
}

/** An untouched sample or starter ruleset can be loaded again at any time; everything else is the person's own. */
export const isWorthKeeping = ({ origin, draft }: Trial): boolean => origin === 'zip' || draft.steps.length > 0;

// --- Work from before ----------------------------------------------------------------

/** The edits that were there before this tab opened the files. `null`: the files were opened here. */
export type EarlierEdits = ReadonlySet<FileMutation> | null;

/** For files that the browser had kept: from an earlier visit, from before the login, or from another tab. */
export const earlierEdits = ({ draft }: Trial): EarlierEdits => new Set(draft.steps.map(({ mutate }) => mutate));

/** Whether earlier work is open. Of a sample, only its edits are: without them, it is like one just opened. */
export const holdsEarlierWork = ({ origin, draft }: Trial, earlier: EarlierEdits): boolean =>
  earlier !== null && (origin !== 'sample' || draft.steps.some(({ mutate }) => earlier.has(mutate)));

export const startsFromSameFiles = (a: Trial | null, b: Trial): boolean => a !== null && sameFiles(a.draft.base, b.draft.base);

/** After another tab changed what is kept. Its edits to the files that are open here only go on with the same work. */
export const earlierEditsAfterSync = (current: Trial | null, earlier: EarlierEdits, next: Trial): EarlierEdits =>
  current && startsFromSameFiles(current, next) && !holdsEarlierWork(current, earlier) ? null : earlierEdits(next);

/** The draft as the preview shows it, or `null` when even the files it started from no longer compile. */
export function trialPreview(draft: ProjectDraft, project: DraftProject = TRIAL_PROJECT): ProjectPreviewResponse | null {
  const { ruleset } = compileDraft(project, draft.base);
  if (!ruleset) return null;
  const start = { ruleset, projection: { visibility: ruleset.visibility }, availableCompareBases: [] };
  return draftPreview(project, draft, start as unknown as ProjectPreviewResponse);
}

/** The files for a new project. A copy of the sample or the starter ruleset takes the project's name and slug; a person's own files only a new name. */
export function trialProjectFiles({ origin, draft }: Trial, name: string, shownName: string): BalancingFileMap {
  const files = draftFiles(draft);
  if (origin === 'zip') return name === shownName ? files : mutateManifest(files, { name });
  const slug = slugFromName(name);
  return mutateManifest(files, { name, ...(SAFE_SLUG.test(slug) && { slug }) });
}

// --- Browser storage -----------------------------------------------------------------

interface StoredTrial extends StoredDraft {
  v: 1;
  origin: TrialOrigin;
}

export const encodeTrial = ({ origin, draft }: Trial): string => JSON.stringify({ v: 1, origin, ...encodeDraft(draft) } satisfies StoredTrial);

/** Returns `null` for anything that this site did not write. */
export function decodeTrial(raw: string | null): Trial | null {
  if (!raw) return null;
  try {
    const stored: unknown = JSON.parse(raw);
    if (!isRecord(stored) || stored.v !== 1) return null;
    const origin = TRIAL_ORIGINS.find((known) => known === stored.origin);
    const draft = origin && decodeDraft(stored, 1);
    return draft ? { origin, draft } : null;
  } catch {
    return null;
  }
}

export function loadTrial(): Trial | null {
  try {
    return decodeTrial(window.localStorage.getItem(TRIAL_STORAGE_KEY));
  } catch {
    return null;
  }
}

/**
 * Keeps the trial for the next visit. Returns `false` when the browser refuses, for example for lack of space.
 * With `untouched`, files that nobody has edited are kept as well.
 */
export function storeTrial(trial: Trial | null, { untouched = false } = {}): boolean {
  const keep = trial !== null && (untouched || isWorthKeeping(trial));
  try {
    if (keep) window.localStorage.setItem(TRIAL_STORAGE_KEY, encodeTrial(trial));
    else window.localStorage.removeItem(TRIAL_STORAGE_KEY);
    return true;
  } catch {
    return !keep;
  }
}

export const hasTrialEdits = (trial: Trial | null): boolean => trial !== null && isDirty(trial.draft);
