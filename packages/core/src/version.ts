import { getCatalog } from '@rbd/catalog';

/** The version of all of Ready by Daylight. `pnpm release:version` writes this line; the source is the root package.json. */
export const RBD_VERSION = '0.2.0';

/** The `schema_version` of the YAML files that this code reads. Changes on its own, not with `RBD_VERSION`. */
export const RULESET_SCHEMA_VERSION = 3;

/** Replaced by the bundlers. See scripts/build-commit.ts. */
declare const __RBD_COMMIT__: string | undefined;

/** The Git commit of this build, ending in `-dirty` if files had been changed. `null` when run from source. */
export const RBD_COMMIT: string | null = (typeof __RBD_COMMIT__ === 'string' && __RBD_COMMIT__) || null;

/**
 * The software that read rules or judged a build. It accompanies results and is never part of a
 * compiled ruleset, a content hash or a violation's identity, which must not change with a release.
 */
export interface RuntimeEnvironment {
  version: string;
  commit: string | null;
  /** The newest catalog in this build. A ruleset can be locked to an older one. */
  catalogVersion: string;
  rulesetSchemaVersion: number;
}

export const runtimeEnvironment = (): RuntimeEnvironment => ({
  version: RBD_VERSION,
  commit: RBD_COMMIT,
  catalogVersion: getCatalog().version,
  rulesetSchemaVersion: RULESET_SCHEMA_VERSION,
});
