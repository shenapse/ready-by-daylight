/**
 * What a run of the Release workflow does. `main` prepares versions and never publishes. `production`
 * publishes versions and never makes them. See docs/releasing.md.
 */
import { compareVersions } from './lib.ts';

export interface MainState {
  /** The version in package.json. */
  version: string;
  /** Every version that has a tag. */
  tagged: string[];
  /** How many changesets are pending. */
  changesets: number;
}

export interface ProductionState extends MainState {
  /** The commit of this version's tag, if there is one. */
  tagCommit?: string;
  /** Whether its GitHub Release exists, which is created last, and npm has it if it should. */
  released: boolean;
  head: string;
  /** The first commit of production that has this version and no pending changesets. */
  cleanCommit?: string;
  /** The version typed into "Run workflow". Absent for a push. */
  requested?: string;
}

export type Plan =
  | { action: 'none'; reason: string; warning?: string }
  | { action: 'version-pr'; reason: string }
  | { action: 'release'; commit: string; reason: string };

/** After a push to main: keep the Release PR up to date, or do nothing. */
export function decideMain({ version, tagged, changesets }: MainState): Exclude<Plan, { action: 'release' }> {
  if (changesets === 0) return { action: 'none', reason: 'No changesets are pending. Versions are released from production.' };
  if (tagged.length === 0) {
    return { action: 'none', reason: `${changesets} changesets are pending. The Release PR comes after the first release, v${version}, which is started by hand on production.` };
  }
  return { action: 'version-pr', reason: `${changesets} changesets are waiting for the next version.` };
}

/** After a push to production, or when started by hand there. Throws if the version cannot or must not be released. */
export function decideProduction(state: ProductionState): Exclude<Plan, { action: 'version-pr' }> {
  const { version, tagged, tagCommit, released, head, cleanCommit, changesets, requested } = state;
  if (requested !== undefined && requested.replace(/^v/, '') !== version) {
    throw new Error(`Asked to release ${requested}, but production has version ${version}`);
  }
  if (released) {
    if (!tagCommit) throw new Error(`v${version} has a GitHub Release but no tag here. Were the tags fetched?`);
    return {
      action: 'none',
      reason: `v${version} is already released.`,
      ...(changesets > 0 && { warning: `production has ${changesets} changesets that are in no version yet. They are released with the next version.` }),
    };
  }
  // Production was turned back, or an old run was repeated.
  const newer = tagged.find((other) => compareVersions(other, version) > 0);
  if (newer) throw new Error(`v${newer} exists, so the older v${version} is not released any more`);
  // A tag fixes the commit for good, so a second attempt publishes the same thing.
  if (tagCommit) return { action: 'release', commit: tagCommit, reason: `Continuing the release of v${version}, which has a tag but is not complete.` };
  // The first release. Merging the release tooling must not publish anything by itself.
  if (tagged.length === 0) {
    if (requested === undefined) {
      return { action: 'none', reason: `v${version} would be the first release. To publish it, run this workflow by hand on production and enter ${version}.` };
    }
    if (changesets > 0) {
      throw new Error(`The first release has no changesets. On main, move their text into the ${version} entry of CHANGELOG.md and delete them. Then merge main into production`);
    }
    return { action: 'release', commit: head, reason: `Releasing v${version}, the first version.` };
  }
  // By hand, the newest commit can stand in for one that turned out to be broken.
  const commit = requested !== undefined && changesets === 0 ? head : cleanCommit;
  if (!commit) {
    throw new Error(
      `v${version} came to production together with ${changesets} changesets that belong to a later version. Nothing was published. ` +
        'Merge the Release PR into main, then main into production: that version includes this one',
    );
  }
  return { action: 'release', commit, reason: `Releasing v${version}.` };
}
