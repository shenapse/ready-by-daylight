import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { requireBundleLimits } from './bundle.js';
import { catalogOfFiles, MutationError } from './mutator.js';
import { validateWorkspace } from './parser.js';
import { classifyPath, MANIFEST_PATH, normalizeFileMap, normalizeWorkspacePath } from './paths.js';
import type { BalancingFileMap, DiagnosticCode, ValidationDiagnostic } from './types.js';

/** Errors in the structure of a file, which edits of single rules can neither get past nor correct. */
export const REPAIRABLE_CODES: readonly DiagnosticCode[] = ['yaml_syntax_error', 'schema_violation', 'unknown_key', 'misplaced_key'];

export interface FileRepair {
  /** An existing workspace file, except `manifest.yaml`. */
  path: string;
  /** The complete corrected text. */
  text: string;
}

/**
 * Replaces the text of a file whose structure is broken. It is no way to write files freely:
 *
 * - `manifest.yaml` is refused in any state. It holds the slug and the visibility, and while it is
 *   broken nothing says reliably what those were, so no comparison could protect them.
 * - The file must exist, be part of the workspace layout, and have a structural error right now.
 * - The new text must have none, so a repaired file cannot be written this way again.
 *
 * Other errors, such as an unknown slug, may remain: the edits of single rules correct those.
 */
export function repairFile(
  files: BalancingFileMap,
  { path: given, text }: FileRepair,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  const normalized = normalizeFileMap(files);
  const path = normalizeWorkspacePath(given);
  if (path === MANIFEST_PATH) {
    throw new MutationError('invalid_argument', `${MANIFEST_PATH} cannot be repaired this way, because it holds the slug and the visibility settings; the organizer has to correct it.`);
  }
  if (path === null || classifyPath(path).kind === 'other' || !Object.hasOwn(normalized, path)) {
    throw new MutationError('invalid_argument', `${JSON.stringify(given)} is not an existing rule or changelog file of this workspace.`);
  }
  // Checked alone, so that problems elsewhere cannot use up the limit on diagnostics.
  const locked = catalogOfFiles(normalized, catalog);
  const errorsIn = (content: string) =>
    validateWorkspace({ [path]: content }, locked).filter(({ file, severity }) => file === path && severity === 'error');
  const isStructural = ({ code }: ValidationDiagnostic) => REPAIRABLE_CODES.includes(code);
  if (!errorsIn(normalized[path]!).some(isStructural)) {
    throw new MutationError('invalid_argument', `${path} has no syntax or schema error, so its text cannot be replaced; edit its rules instead.`);
  }
  if (text.trim() === '') throw new MutationError('invalid_argument', 'The corrected text cannot be empty.');
  const repaired = { ...normalized, [path]: text };
  // Before parsing, which takes longer the larger the text is.
  requireBundleLimits(repaired);
  // Neither can the slug that a group or killer file declares be corrected by other edits.
  const remaining = errorsIn(text).filter((error) => isStructural(error) || error.code === 'file_name_mismatch');
  if (remaining.length > 0) {
    const shown = remaining.slice(0, 5).map(({ line, column, message }) => `${line ?? 1}:${column ?? 1} ${message}`);
    const more = remaining.length > shown.length ? ` (and ${remaining.length - shown.length} more)` : '';
    throw new MutationError('invalid_yaml', `The new text of ${path} still has errors, so nothing was replaced: ${shown.join(' ')}${more}`);
  }
  return repaired;
}
