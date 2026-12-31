import { type BalancingFileMap, mutateManifest, SAFE_SLUG } from '@rbd/core';
import { slugFromName } from './projects';

/** `live` is the published version of the ruleset with the project's slug, `published` any other ruleset. */
export type StarterTemplate = 'live' | 'empty' | 'published' | 'sample' | 'zip' | 'github';

/**
 * The ways to start a project. Only one that belongs to a published ruleset can continue from it, and
 * GitHub needs a server that is set up for it.
 */
export const starterTemplates = (isLive: boolean, hasGitHub = false): readonly StarterTemplate[] => [
  ...(isLive ? (['live'] as const) : []),
  'empty',
  'published',
  'sample',
  'zip',
  ...(hasGitHub ? (['github'] as const) : []),
];

/**
 * The choice in force: the first one until somebody chooses, and again when the slug, or not being
 * allowed to use GitHub, rules theirs out.
 */
export function effectiveTemplate(chosen: StarterTemplate | null, isLive: boolean, mayUseGitHub = false): StarterTemplate {
  const templates = starterTemplates(isLive, mayUseGitHub);
  return chosen !== null && templates.includes(chosen) ? chosen : templates[0]!;
}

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
