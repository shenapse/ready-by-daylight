import { type BalancingFileMap, mutateManifest, SAFE_SLUG } from '@rbd/core';
import { decodeDraft, encodeDraft, isRecord, type StoredDraft } from './draftStorage';
import { compileDraft, createDraft, draftFiles, draftPreview, type DraftProject, isDirty, type ProjectDraft } from './projectDraft';
import { slugFromName } from './projects';
import { sampleStarterFiles } from './starters';
import type { ProjectDetail, ProjectPreviewResponse } from './types';

// Editing without an account (`/try`). The files stay in this browser until the person creates a
// project from them.

export type TrialOrigin = 'sample' | 'zip';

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
} as unknown as ProjectDetail;

export const createTrial = (origin: TrialOrigin, files: BalancingFileMap): Trial => ({ origin, draft: createDraft(files, 1) });

export const sampleTrial = async (name: string): Promise<Trial> => createTrial('sample', await sampleStarterFiles(name));

/** An untouched sample can be loaded again at any time; everything else is the person's own. */
export const isWorthKeeping = ({ origin, draft }: Trial): boolean => origin === 'zip' || draft.steps.length > 0;

/** The draft as the preview shows it, or `null` when even the files it started from no longer compile. */
export function trialPreview(draft: ProjectDraft, project: DraftProject = TRIAL_PROJECT): ProjectPreviewResponse | null {
  const { ruleset } = compileDraft(project, draft.base);
  if (!ruleset) return null;
  const start = { ruleset, projection: { visibility: ruleset.visibility }, availableCompareBases: [] };
  return draftPreview(project, draft, start as unknown as ProjectPreviewResponse);
}

/** The files for a new project. A copy of the sample takes the project's name and slug; a person's own files only a new name. */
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
    if (!isRecord(stored) || stored.v !== 1 || (stored.origin !== 'sample' && stored.origin !== 'zip')) return null;
    const draft = decodeDraft(stored, 1);
    return draft && { origin: stored.origin, draft };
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

/** Keeps the trial for the next visit. Returns `false` when the browser refuses, for example for lack of space. */
export function storeTrial(trial: Trial | null): boolean {
  try {
    if (trial && isWorthKeeping(trial)) window.localStorage.setItem(TRIAL_STORAGE_KEY, encodeTrial(trial));
    else window.localStorage.removeItem(TRIAL_STORAGE_KEY);
    return true;
  } catch {
    return trial === null || !isWorthKeeping(trial);
  }
}

export const hasTrialEdits = (trial: Trial | null): boolean => trial !== null && isDirty(trial.draft);
