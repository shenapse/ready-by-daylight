import { type BalancingFileMap, mutateManifest, SAFE_SLUG } from '@rbd/core';
import { compileDraft, createDraft, draftFiles, draftPreview, type DraftProject, type FileMutation, isDirty, type ProjectDraft } from './projectDraft';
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

interface StoredStep {
  label: string;
  /** Only the files that the edit changed; `null` for one it removed. */
  changed: Record<string, string | null>;
}

interface StoredTrial {
  v: 1;
  origin: TrialOrigin;
  base: BalancingFileMap;
  steps: StoredStep[];
}

function changedFiles(before: BalancingFileMap, after: BalancingFileMap): StoredStep['changed'] {
  const changed: StoredStep['changed'] = {};
  for (const [path, content] of Object.entries(after)) if (before[path] !== content) changed[path] = content;
  for (const path of Object.keys(before)) if (!Object.hasOwn(after, path)) changed[path] = null;
  return changed;
}

function applyChanged(files: BalancingFileMap, changed: StoredStep['changed']): BalancingFileMap {
  const next = { ...files };
  for (const [path, content] of Object.entries(changed)) {
    if (content === null) delete next[path];
    else next[path] = content;
  }
  return next;
}

/** What a stored edit did is known only as whole files, so it fits only files that nobody changed since. */
const storedEdit =
  (before: BalancingFileMap, changed: StoredStep['changed']): FileMutation =>
  (files) => {
    const stale = Object.keys(changed).find((path) => files[path] !== before[path]);
    if (stale !== undefined) throw new Error(`Another edit changed ${stale} as well.`);
    return applyChanged(files, changed);
  };

export function encodeTrial({ origin, draft }: Trial): string {
  let before = draft.base;
  const steps = draft.steps.map(({ label, files }) => {
    const changed = changedFiles(before, files);
    before = files;
    return { label, changed };
  });
  return JSON.stringify({ v: 1, origin, base: draft.base, steps } satisfies StoredTrial);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isStep = (value: unknown): value is StoredStep =>
  isRecord(value) &&
  typeof value.label === 'string' &&
  isRecord(value.changed) &&
  Object.values(value.changed).every((content) => content === null || typeof content === 'string');

/** Returns `null` for anything that this site did not write. */
export function decodeTrial(raw: string | null): Trial | null {
  if (!raw) return null;
  try {
    const stored: unknown = JSON.parse(raw);
    if (!isRecord(stored) || stored.v !== 1 || (stored.origin !== 'sample' && stored.origin !== 'zip')) return null;
    const { base, steps } = stored;
    if (!isRecord(base) || !Object.values(base).every((content) => typeof content === 'string')) return null;
    if (!Array.isArray(steps) || !steps.every(isStep)) return null;
    let files = base as BalancingFileMap;
    return {
      origin: stored.origin,
      draft: {
        ...createDraft(files, 1),
        steps: steps.map(({ label, changed }) => {
          const before = files;
          files = applyChanged(before, changed);
          return { label, files, mutate: storedEdit(before, changed) };
        }),
      },
    };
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
