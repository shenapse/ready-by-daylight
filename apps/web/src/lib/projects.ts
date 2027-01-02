import type {
  AuthMeResponse,
  AutoPublishDecision,
  Eligibility,
  GitHubAutoPublish,
  GitHubCandidateResponse,
  GitHubSourceConfirmation,
  GitHubSyncMode,
  ProjectDetail,
  ProjectSummary,
} from './types';

export const PROJECT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A ruleset slug made from a name; empty when the name has no Latin letters or digits. */
export const slugFromName = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');

/** The requirements the person misses for changing this project, if any. The server decides. */
export function unmetForProject(
  project: Pick<ProjectSummary, 'owner' | 'management'> & Partial<Pick<ProjectSummary, 'isGuest'>>,
  auth: Pick<AuthMeResponse, 'eligibility'>,
): Eligibility | null {
  if (!auth.eligibility) return null;
  let needed: Eligibility;
  if (project.isGuest) {
    needed = auth.eligibility.projectCollaborator;
  } else if (project.owner.kind === 'personal') {
    needed = project.management === 'github' ? auth.eligibility.personalGithub : auth.eligibility.personalProject;
  } else {
    const { role } = project.owner;
    needed = auth.eligibility[role === 'owner' ? 'orgOwner' : role === 'admin' ? 'orgManager' : 'orgCollaborator'];
  }
  return needed.eligible ? null : needed;
}

/** Whether the person may delete versions: the owner of a personal project, and an organization's owner and managers. */
export const managesHistory = ({ owner, isGuest }: Pick<ProjectSummary, 'owner' | 'isGuest'>): boolean =>
  !isGuest && (owner.kind === 'personal' || owner.role !== 'editor');

export type EditBlocker = 'github' | 'inactive' | 'suspended' | 'ownerSuspended' | 'requirements';

/** Why the person cannot change the files on the website, if so. The server decides. */
export function editBlocker(
  project: Pick<ProjectSummary, 'owner' | 'management' | 'inactivity'> & Partial<Pick<ProjectSummary, 'isGuest'>>,
  auth: Pick<AuthMeResponse, 'eligibility'>,
): EditBlocker | null {
  if (project.management === 'github') return 'github';
  if (project.inactivity?.inactive) return 'inactive';
  if (project.owner.suspended) return project.owner.kind === 'org' ? 'suspended' : 'ownerSuspended';
  return unmetForProject(project, auth) ? 'requirements' : null;
}

/** The same for issuing a preview link, which reaches outsiders: organization editors need MFA too. */
export function unmetForSharing(
  project: Pick<ProjectSummary, 'owner' | 'management'>,
  auth: Pick<AuthMeResponse, 'eligibility'>,
): Eligibility | null {
  if (project.owner.kind === 'personal' || project.owner.role !== 'editor') return unmetForProject(project, auth);
  const needed = auth.eligibility?.orgCollaboratorPublishing;
  return !needed || needed.eligible ? null : needed;
}

/**
 * The confirmation to send for a checked repository version. When the replaced link publishes
 * automatically, the mode comes only from the separate decision; `null` while that is missing.
 */
export function sourceConfirmation(
  prepared: Pick<GitHubCandidateResponse, 'candidate' | 'autoPublish'>,
  modes: Pick<GitHubSourceConfirmation, 'syncMode' | 'publishMode'>,
  decision: AutoPublishDecision | null,
): GitHubSourceConfirmation | null {
  const candidateId = prepared.candidate.id;
  const { autoPublish } = prepared;
  if (!autoPublish) return { candidateId, ...modes };
  if (!decision || (decision === 'continue' && !canContinueAutoPublish(autoPublish, modes.syncMode))) return null;
  return {
    candidateId,
    syncMode: modes.syncMode,
    publishMode: decision === 'continue' ? autoPublish.publishMode : 'manual',
    autoPublish: { ...autoPublish, decision },
  };
}

/** Publishing pushes needs pushes to be synced. */
export const canContinueAutoPublish = (autoPublish: GitHubAutoPublish, syncMode: GitHubSyncMode): boolean =>
  autoPublish.publishMode !== 'push' || syncMode === 'push';

export type ProjectState = 'inactive' | 'unreadable' | 'invalid' | 'ready';

/** The most important thing to say about a project's newest files. */
export function projectState(project: ProjectSummary & { sourceErrorCode?: string | null }): ProjectState {
  if (project.inactivity?.inactive) return 'inactive';
  if (project.sourceErrorCode) return 'unreadable';
  return project.sourceValid ? 'ready' : 'invalid';
}

/** Fills in the comparisons that the server left out, which hold as long as both sides are the same. */
export function keepComparisons(next: ProjectDetail, previous: ProjectDetail | null): ProjectDetail {
  if (!previous || previous.id !== next.id || previous.source?.id !== next.source?.id) return next;
  const keepEvent = <T extends { id: string; onlyFilesChanged: boolean | null }>(event: T, known: readonly T[]): T => ({
    ...event,
    onlyFilesChanged: event.onlyFilesChanged ?? known.find(({ id }) => id === event.id)?.onlyFilesChanged ?? null,
  });
  const { published } = next;
  return {
    ...next,
    published: published && {
      ...published,
      onlyFilesChanged:
        published.onlyFilesChanged ??
        (previous.published?.version.id === published.version.id ? previous.published.onlyFilesChanged : null),
    },
    events: next.events.map((event) => keepEvent(event, previous.events)),
    liveEvents: next.liveEvents.map((event) => keepEvent(event, previous.liveEvents)),
  };
}
