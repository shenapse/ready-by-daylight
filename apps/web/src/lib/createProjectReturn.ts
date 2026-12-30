/** The form for a new project from GitHub, shown again after the authorization, which leaves the site. */
export interface CreateProjectReturn {
  /** `null` for a personal project. */
  orgSlug: string | null;
  name: string;
  /** `null` while it follows the name. */
  slug: string | null;
}

export const CREATE_PROJECT_RETURN_KEY = 'rbd:createProjectReturn';
/** Longer than an authorization takes; its state cookie lasts 10 minutes. */
export const CREATE_PROJECT_RETURN_TTL_MS = 15 * 60_000;

/** Kept for this browser tab only. Without storage the authorization still works, but the input is lost. */
export function storeCreateProjectReturn(userId: string, value: CreateProjectReturn): void {
  try {
    window.sessionStorage.setItem(
      CREATE_PROJECT_RETURN_KEY,
      JSON.stringify({ v: 1, at: Date.now(), userId, template: 'github', ...value }),
    );
  } catch {
    // Storage is full or disabled.
  }
}

/**
 * Reads the kept input once. It is dropped when it is old or another account's, and on a visit that does
 * not come back from GitHub: somebody who left the authorization is not surprised by the form later.
 */
export function takeCreateProjectReturn(userId: string, fromGitHub: boolean): CreateProjectReturn | null {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(CREATE_PROJECT_RETURN_KEY) ?? 'null');
    window.sessionStorage.removeItem(CREATE_PROJECT_RETURN_KEY);
    if (!fromGitHub || typeof stored?.at !== 'number') return null;
    const age = Date.now() - stored.at;
    if (age < 0 || age > CREATE_PROJECT_RETURN_TTL_MS) return null;
    if (stored.v !== 1 || stored.userId !== userId || stored.template !== 'github') return null;
    return {
      orgSlug: typeof stored.orgSlug === 'string' ? stored.orgSlug : null,
      name: typeof stored.name === 'string' ? stored.name : '',
      slug: typeof stored.slug === 'string' ? stored.slug : null,
    };
  } catch {
    return null;
  }
}

/** The kept input if it belongs to the form of this owner; `undefined` is the person themselves. */
export const returnedFor = (
  returned: CreateProjectReturn | null,
  orgSlug: string | undefined,
): CreateProjectReturn | null => (returned?.orgSlug === (orgSlug ?? null) ? returned : null);
