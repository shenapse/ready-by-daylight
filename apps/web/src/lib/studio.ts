import { projectPublicRuleset, type ValidationDiagnostic } from '@rbd/core';
import { parsePreviewSearch, type PreviewSearch, type PreviewTab } from './projectPreview';
import { TRIAL_PROJECT } from './trial';
import type { ProjectComparison, ProjectDetail, ProjectPreviewResponse, ProjectSnapshot, SandboxStateResponse } from './types';

// The folder of a local `rbd serve` in the form that the preview of a project takes.

/** What only the Studio has, beside the review that it shares with the editors. */
export const STUDIO_TOOLS = ['files', 'provenance', 'mcp'] as const;
export type StudioTool = (typeof STUDIO_TOOLS)[number];

export interface StudioSearch extends PreviewSearch {
  /** Defaults to the review. */
  view?: StudioTool;
  /** The file that is open among the files, and the line to point out. */
  file?: string;
  line?: number;
}

/** The tabs that the Studio had before it shared the review. Links to them are still around. */
const FORMER_TABS: Readonly<Record<string, { tab?: PreviewTab; view?: StudioTool }>> = {
  diagnostics: { tab: 'health' },
  rules: { tab: 'killers' },
  diff: { tab: 'changes' },
  provenance: { view: 'provenance' },
  mcp: { view: 'mcp' },
};

/** The same places in the Studio, which shows the files as they are and has one reference. */
export function parseStudioSearch(search: Record<string, unknown>): StudioSearch {
  const { snapshot: _snapshot, base: _base, edit: _edit, ...places } = parsePreviewSearch(search);
  const former = typeof search.tab === 'string' && Object.hasOwn(FORMER_TABS, search.tab) ? FORMER_TABS[search.tab] : undefined;
  const file = typeof search.file === 'string' && search.file.length <= 200 ? search.file : undefined;
  const line = Number(search.line);
  return {
    ...places,
    view: STUDIO_TOOLS.find((tool) => tool === search.view),
    file,
    line: file !== undefined && Number.isSafeInteger(line) && line > 0 ? line : undefined,
    ...former,
  };
}

/** Stands in for the project that the preview expects; a local folder has none. */
export const STUDIO_PROJECT: ProjectDetail = { ...TRIAL_PROJECT, id: 'local', slug: 'local' };

function studioSnapshot(state: SandboxStateResponse, diagnostics: ValidationDiagnostic[], valid: boolean): ProjectSnapshot {
  const count = (wanted: ValidationDiagnostic['severity']) => diagnostics.filter(({ severity }) => severity === wanted).length;
  return {
    id: valid ? 'local' : 'local-source',
    revision: state.revision ?? 1,
    valid,
    errorCount: count('error'),
    warningCount: count('warning'),
    fileCount: state.files.length,
    diagnostics,
    via: 'upload',
    label: null,
    createdAt: new Date(state.updatedAt ?? 0).getTime(),
  };
}

/**
 * The folder as the preview shows it: the last valid version while the files have errors, with the errors
 * beside it. `null` until the files have been valid once.
 */
export function studioPreview(state: SandboxStateResponse): ProjectPreviewResponse | null {
  const { ruleset, ok } = state;
  if (!ruleset) return null;
  const diagnostics = ok ? state.diagnostics : (state.lastGoodDiagnostics ?? []);
  return {
    snapshot: studioSnapshot(state, diagnostics, true),
    isLatest: ok,
    projection: projectPublicRuleset(ruleset, ruleset.visibility),
    ruleset,
    diagnostics,
    sourceSnapshot: ok ? null : studioSnapshot(state, state.diagnostics, false),
    sourceDiagnostics: ok ? [] : state.diagnostics.filter(({ severity }) => severity === 'error'),
    availableCompareBases: state.baseline ? ['baseline'] : [],
  };
}

/** What changed since the baseline, which the server keeps in memory. */
export const studioComparison = (state: SandboxStateResponse, { snapshot }: ProjectPreviewResponse): ProjectComparison | null =>
  state.baseline && state.diff && state.review ? { snapshot, diff: state.diff, review: state.review, before: state.baseline } : null;
