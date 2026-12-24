import { type BalancingFileMap, mutateManifest, SAFE_SLUG } from '@rbd/core';
import { slugFromName } from './projects';

/** `blank` is the server's starter ruleset, or the live version of an organization's ruleset. */
export type StarterTemplate = 'blank' | 'sample' | 'zip';
export const STARTER_TEMPLATES: readonly StarterTemplate[] = ['blank', 'sample', 'zip'];

/**
 * The sample league under the project's own name and slug. What is true of the public example only stays
 * behind: its description, and that anyone may download the files. Loaded only when somebody chooses it.
 */
export async function sampleStarterFiles(name: string, slug?: string): Promise<BalancingFileMap> {
  const { SAMPLE_LEAGUE_FILES } = await import('./sampleLeagueFiles');
  const own = slug ?? slugFromName(name);
  return mutateManifest(
    { ...SAMPLE_LEAGUE_FILES },
    { name, description: null, allowDataDownload: null, ...(SAFE_SLUG.test(own) && { slug: own }) },
  );
}
