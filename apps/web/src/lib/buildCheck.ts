import type { BuildLoadout, BuildViolation, CompiledRuleset } from '@rbd/core';
import { validateBuild } from '@rbd/core';
import { getCatalog } from '@rbd/catalog';

const violationKey = ({ code, slotRef, entitySlugs }: BuildViolation): string =>
  JSON.stringify([code, slotRef.role, slotRef.survivorIndex ?? 0, [...entitySlugs].sort()]);

export interface BuildRegression {
  /** Legal under the reference, but not any more. */
  newlyInvalid: boolean;
  /** Not legal under the reference, but now. */
  newlyValid: boolean;
  /** Violations that the reference did not have. */
  added: BuildViolation[];
}

/** How the ruling on a build changed since a reference version. */
export function compareBuildValidity(
  build: BuildLoadout,
  violations: readonly BuildViolation[],
  before: CompiledRuleset,
): BuildRegression {
  const previous = validateBuild(build, before, getCatalog());
  const known = new Set(previous.violations.map(violationKey));
  return {
    newlyInvalid: previous.isValid && violations.length > 0,
    newlyValid: !previous.isValid && violations.length === 0,
    added: violations.filter((violation) => !known.has(violationKey(violation))),
  };
}
