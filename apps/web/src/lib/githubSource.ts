import type { GitHubGrantRepository } from './types';

/** One folder of a branch, as the forms edit it. */
export interface GitHubSource {
  /** `repositoryKey` of the chosen repository. */
  repository: string;
  branch: string;
  directory: string;
}

export const repositoryKey = (repo: { installationId: number; repositoryId: number }): string =>
  `${repo.installationId}:${repo.repositoryId}`;

/** What the form shows first: the source that is linked already, else the first repository. */
export function initialGitHubSource(
  repositories: readonly GitHubGrantRepository[],
  linked?: { installationId: number; repositoryId: number; branch: string; directory: string } | null,
): GitHubSource {
  const initial =
    repositories.find((repo) => linked && repositoryKey(repo) === repositoryKey(linked)) ?? repositories[0];
  return {
    repository: initial ? repositoryKey(initial) : '',
    branch: linked?.branch ?? initial?.defaultBranch ?? 'main',
    directory: linked?.directory ?? '',
  };
}

/** Whether the chosen repository is missing from what GitHub lists now. Without any list, nobody can tell. */
export const isSourceGone = (repositories: readonly GitHubGrantRepository[], chosen: GitHubSource | null): boolean =>
  chosen !== null && repositories.length > 0 && !repositories.some((repo) => repositoryKey(repo) === chosen.repository);

/**
 * The source to show: the chosen one as long as GitHub lists its repository. A branch belongs to its
 * repository, so another repository starts from its own default branch.
 */
export function currentGitHubSource(
  repositories: readonly GitHubGrantRepository[],
  chosen: GitHubSource | null,
  linked?: Parameters<typeof initialGitHubSource>[1],
): GitHubSource {
  if (!chosen) return initialGitHubSource(repositories, linked);
  return isSourceGone(repositories, chosen) ? { ...initialGitHubSource(repositories), directory: chosen.directory } : chosen;
}

/** The chosen repository, or the first one when the grant no longer lists it. */
export const sourceRepository = (
  repositories: readonly GitHubGrantRepository[],
  source: GitHubSource,
): GitHubGrantRepository | undefined =>
  repositories.find((repo) => repositoryKey(repo) === source.repository) ?? repositories[0];

/** The source as the API takes it. */
export const sourcePayload = (repository: GitHubGrantRepository, source: GitHubSource) => ({
  installationId: repository.installationId,
  repositoryId: repository.repositoryId,
  branch: source.branch.trim(),
  directory: source.directory.trim(),
});
