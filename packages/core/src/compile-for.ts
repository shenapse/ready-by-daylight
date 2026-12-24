import { compileRuleset } from './compiler.js';
import { MANIFEST_PATH } from './paths.js';
import type { BalancingFileMap, CompileResult, HotfixOverlay, ValidationDiagnostic } from './types.js';

/**
 * Compiles for a specific ruleset. The result carries that ruleset's slug rather than the manifest's,
 * because builds refer to rulesets by it.
 */
export function compileFor(rulesetSlug: string, files: BalancingFileMap, hotfix?: HotfixOverlay): CompileResult {
  const result = compileRuleset(files, { hotfix });
  if (!result.ruleset || result.ruleset.slug === rulesetSlug) return result;
  const mismatch: ValidationDiagnostic = {
    severity: 'warning',
    code: 'file_name_mismatch',
    file: MANIFEST_PATH,
    message: `The manifest slug is "${result.ruleset.slug}", but this upload targets "${rulesetSlug}"`,
    suggestions: [rulesetSlug],
  };
  return {
    ...result,
    ruleset: { ...result.ruleset, slug: rulesetSlug },
    diagnostics: [...result.diagnostics, mismatch],
  };
}

/**
 * Compiles the files of a project, on the server and in the web editor alike. A personal project
 * publishes under event IDs, so its manifest may use any slug.
 */
export function compileProjectFiles(
  { slug, personal }: { slug: string; personal: boolean },
  files: BalancingFileMap,
): CompileResult {
  const result = compileFor(slug, files);
  if (!personal) return result;
  const isSlugMismatch = (d: ValidationDiagnostic) =>
    d.code === 'file_name_mismatch' && d.file === MANIFEST_PATH && d.suggestions?.[0] === slug;
  return { ...result, diagnostics: result.diagnostics.filter((d) => !isSlugMismatch(d)) };
}
