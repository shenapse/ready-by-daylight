import {
  type BalancingFileMap,
  compileProjectFiles,
  type CompiledRuleset,
  type CompileResult,
  diffCompiledRulesets,
  projectPublicRuleset,
  reviewPublication,
  type ValidationDiagnostic,
  withoutProvenance,
} from '@rbd/core';
import type { DraftOperation } from './draftOperations';
import type { PreviewBase } from './projectPreview';
import type { ProjectComparison, ProjectDetail, ProjectPreviewResponse, ProjectSnapshot } from './types';

// Unsaved edits of a project's files, kept in the browser until they are saved as one version.

export type FileMutation = (files: BalancingFileMap) => BalancingFileMap;

export interface DraftEdit {
  /** What the edit does, in the person's language. */
  label: string;
  /** Kept, so that the edit can be applied again to files that changed meanwhile. */
  mutate: FileMutation;
  /** What `mutate` does, for the browser to keep. Without them, it keeps only the files they led to. */
  operations?: readonly DraftOperation[];
}

export interface ProjectDraft {
  /** The saved files the draft starts from, and their revision. */
  base: BalancingFileMap;
  revision: number;
  /** Every edit with the files it led to, oldest first. */
  steps: readonly (DraftEdit & { files: BalancingFileMap })[];
  /** Edits taken back since the last new one; the last of them can be done again first. */
  undone: readonly DraftEdit[];
}

export const createDraft = (base: BalancingFileMap, revision: number): ProjectDraft => ({ base, revision, steps: [], undone: [] });

export const draftFiles = ({ base, steps }: ProjectDraft): BalancingFileMap => steps.at(-1)?.files ?? base;

export function sameFiles(a: BalancingFileMap, b: BalancingFileMap): boolean {
  if (a === b) return true;
  const paths = Object.keys(a);
  return paths.length === Object.keys(b).length && paths.every((path) => Object.hasOwn(b, path) && a[path] === b[path]);
}

/** Edits that cancel each other out leave nothing to save. */
export const isDirty = (draft: ProjectDraft | null): draft is ProjectDraft =>
  draft !== null && draft.steps.length > 0 && !sameFiles(draft.base, draftFiles(draft));

/** Adds an edit. Returns the same draft when it changes nothing; errors of the mutation pass through. */
export function applyEdit(draft: ProjectDraft, edit: DraftEdit): ProjectDraft {
  const before = draftFiles(draft);
  const files = edit.mutate(before);
  return sameFiles(before, files) ? draft : { ...draft, steps: [...draft.steps, { ...edit, files }], undone: [] };
}

export const undoEdit = (draft: ProjectDraft): ProjectDraft => ({
  ...draft,
  steps: draft.steps.slice(0, -1),
  undone: [...draft.undone, ...draft.steps.slice(-1)],
});

/** Does the edit that was undone last once more. Errors of the mutation pass through. */
export function redoEdit(draft: ProjectDraft): ProjectDraft {
  const edit = draft.undone.at(-1);
  return edit ? { ...applyEdit(draft, edit), undone: draft.undone.slice(0, -1) } : draft;
}

export interface RebasedDraft {
  draft: ProjectDraft;
  /** Edits that the newer files no longer allow. */
  failed: { label: string; reason: string }[];
}

/** Applies the same edits, one by one, to files that somebody else saved in the meantime. */
export function rebaseDraft(draft: ProjectDraft, base: BalancingFileMap, revision: number): RebasedDraft {
  const failed: RebasedDraft['failed'] = [];
  let next = createDraft(base, revision);
  for (const edit of draft.steps) {
    try {
      next = applyEdit(next, edit);
    } catch (error) {
      failed.push({ label: edit.label, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { draft: next, failed };
}

/** The draft as if some of its edits had never been made; `null` when a later one builds on them. */
export function withoutEdits(draft: ProjectDraft, dropped: ReadonlySet<number>): ProjectDraft | null {
  const steps = draft.steps.filter((_, index) => !dropped.has(index));
  const { draft: next, failed } = rebaseDraft({ ...draft, steps }, draft.base, draft.revision);
  return failed.length > 0 ? null : { ...next, undone: draft.steps.filter((_, index) => dropped.has(index)).reverse() };
}

// --- What the preview shows of a draft --------------------------------------------

export type DraftProject = Pick<ProjectDetail, 'slug' | 'owner'>;

// The edit notice and the page ask for the same states of the files, one right after the other. Only the
// latest few are kept: a draft holds every state, and their rulesets together would take much memory.
const KEPT_COMPILED = 3;
const lastCompiled: { files: BalancingFileMap; key: string; result: CompileResult }[] = [];

/** A state of the files is never changed in place, so the same object compiles to the same result. */
export function compileDraft({ slug, owner }: DraftProject, files: BalancingFileMap): CompileResult {
  const personal = owner.kind === 'personal';
  const key = `${personal}:${slug}`;
  const at = lastCompiled.findIndex((entry) => entry.files === files && entry.key === key);
  const entry = at < 0 ? { files, key, result: compileProjectFiles({ slug, personal }, files) } : lastCompiled.splice(at, 1)[0]!;
  lastCompiled.unshift(entry);
  lastCompiled.length = Math.min(lastCompiled.length, KEPT_COMPILED);
  return entry.result;
}

const count = (diagnostics: readonly ValidationDiagnostic[], wanted: ValidationDiagnostic['severity']) =>
  diagnostics.filter(({ severity }) => severity === wanted).length;

function draftSnapshot({ revision }: ProjectDraft, files: BalancingFileMap, diagnostics: ValidationDiagnostic[], valid: boolean): ProjectSnapshot {
  return {
    id: 'draft',
    revision,
    valid,
    errorCount: count(diagnostics, 'error'),
    warningCount: count(diagnostics, 'warning'),
    fileCount: Object.keys(files).length,
    diagnostics,
    via: 'upload',
    label: null,
    createdAt: Date.now(),
  };
}

/**
 * The preview of a draft in the form the server gives for saved files. While the draft has errors, it
 * shows the newest edit without any (or the server's version), and lists the errors beside it.
 */
export function draftPreview(project: DraftProject, draft: ProjectDraft, server: ProjectPreviewResponse): ProjectPreviewResponse {
  const files = draftFiles(draft);
  const compiled = compileDraft(project, files);
  const view = (ruleset: CompiledRuleset, diagnostics: ValidationDiagnostic[], own: BalancingFileMap) => ({
    ruleset,
    diagnostics,
    snapshot: draftSnapshot(draft, own, diagnostics, true),
    // The published page's own settings, where there are any, are known to the server only.
    projection: projectPublicRuleset(ruleset, server.projection.visibility),
    availableCompareBases: server.availableCompareBases,
  });
  if (compiled.ruleset) {
    return { ...view(compiled.ruleset, compiled.diagnostics, files), isLatest: true, sourceSnapshot: null, sourceDiagnostics: [] };
  }
  const invalid = {
    isLatest: false,
    sourceSnapshot: draftSnapshot(draft, files, compiled.diagnostics, false),
    sourceDiagnostics: compiled.diagnostics.filter(({ severity }) => severity === 'error'),
  };
  for (const earlier of [...draft.steps.slice(0, -1).map((step) => step.files).reverse(), draft.base]) {
    const { ruleset, diagnostics } = compileDraft(project, earlier);
    if (ruleset) return { ...view(ruleset, diagnostics, earlier), ...invalid };
  }
  return { ...server, ...invalid };
}

/** The effect of a draft since a reference, computed as the server does for saved versions. */
export function draftComparison(
  { ruleset, diagnostics, snapshot }: Pick<ProjectPreviewResponse, 'ruleset' | 'diagnostics' | 'snapshot'>,
  before: CompiledRuleset,
): ProjectComparison {
  return {
    snapshot,
    diff: diffCompiledRulesets(before, { ...ruleset, version: before.version }),
    review: reviewPublication(before, ruleset, { diagnostics }),
    before: withoutProvenance(before),
  };
}

export const isServerBase = (base: PreviewBase | null): base is Exclude<PreviewBase, 'saved' | 'start'> =>
  base !== null && base !== 'saved' && base !== 'start';
