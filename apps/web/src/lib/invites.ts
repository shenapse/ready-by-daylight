import { ApiClientError } from './api';

export type InviteOutcome = { kind: 'member'; id: string } | { kind: 'full' } | { kind: 'gone' };

/**
 * What a refused invite means for its page, or null for errors that trying again may solve. `idKey` names
 * the detail with what the person already belongs to.
 */
export function inviteOutcome(error: unknown, idKey: 'watchlistId' | 'projectId'): InviteOutcome | null {
  if (!(error instanceof ApiClientError)) return null;
  const id = error.details?.[idKey];
  if (error.code === 'already_member' && id) return { kind: 'member', id };
  if (error.code === 'member_limit_exceeded') return { kind: 'full' };
  return error.status === 404 || error.code === 'invite_unavailable' ? { kind: 'gone' } : null;
}
