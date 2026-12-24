import type { BalancingFileMap } from '@rbd/core';
import { createDraft, type FileMutation, isDirty, type ProjectDraft } from './projectDraft';

// Drafts in the browser's own storage, so that closing the page or a crash loses no edit.

interface StoredStep {
  label: string;
  /** Only the files that the edit changed; `null` for one it removed. */
  changed: Record<string, string | null>;
}

export interface StoredDraft {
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

export function encodeDraft({ base, steps }: ProjectDraft): StoredDraft {
  let before = base;
  return {
    base,
    steps: steps.map(({ label, files }) => {
      const changed = changedFiles(before, files);
      before = files;
      return { label, changed };
    }),
  };
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStep = (value: unknown): value is StoredStep =>
  isRecord(value) &&
  typeof value.label === 'string' &&
  isRecord(value.changed) &&
  Object.values(value.changed).every((content) => content === null || typeof content === 'string');

/** Returns `null` for anything that {@link encodeDraft} did not write. */
export function decodeDraft({ base, steps }: Record<string, unknown>, revision: number): ProjectDraft | null {
  if (!isRecord(base) || !Object.values(base).every((content) => typeof content === 'string')) return null;
  if (!Array.isArray(steps) || !steps.every(isStep)) return null;
  let files = base as BalancingFileMap;
  return {
    ...createDraft(files, revision),
    steps: steps.map(({ label, changed }) => {
      const before = files;
      files = applyChanged(before, changed);
      return { label, files, mutate: storedEdit(before, changed) };
    }),
  };
}

// --- Drafts of projects --------------------------------------------------------------

export interface KeptDraft {
  draft: ProjectDraft;
  /** When it was changed last. */
  savedAt: number;
}

/** Each account has its own drafts, also where several people share a browser. */
export const projectDraftKey = (userId: string, projectId: string): string => `rbd:projectDraft:${userId}:${projectId}`;

export function loadProjectDraft(userId: string, projectId: string): KeptDraft | null {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(projectDraftKey(userId, projectId)) ?? 'null');
    if (!isRecord(stored) || stored.v !== 1 || typeof stored.revision !== 'number' || typeof stored.savedAt !== 'number') return null;
    const draft = decodeDraft(stored, stored.revision);
    return isDirty(draft) ? { draft, savedAt: stored.savedAt } : null;
  } catch {
    return null;
  }
}

/** Keeps the unsaved edits, or forgets them once there are none. Returns `false` when the browser refuses. */
export function storeProjectDraft(userId: string, projectId: string, draft: ProjectDraft | null): boolean {
  const dirty = isDirty(draft);
  try {
    const key = projectDraftKey(userId, projectId);
    if (dirty) window.localStorage.setItem(key, JSON.stringify({ v: 1, revision: draft.revision, savedAt: Date.now(), ...encodeDraft(draft) }));
    else window.localStorage.removeItem(key);
    return true;
  } catch {
    return !dirty;
  }
}
