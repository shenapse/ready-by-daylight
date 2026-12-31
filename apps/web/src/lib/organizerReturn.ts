import type { RepresentativeMethod } from './types';

export interface OrgRequestForm {
  proposedSlug: string;
  proposedName: string;
  contactUrl: string;
  description: string;
  activityEvidence: string;
  representativeMethod: RepresentativeMethod;
  verificationId: string;
  manualEvidence: string;
  applicantNotes: string;
}

export const EMPTY_ORG_REQUEST: Readonly<OrgRequestForm> = {
  proposedSlug: '',
  proposedName: '',
  contactUrl: '',
  description: '',
  activityEvidence: '',
  representativeMethod: 'discord_guild',
  verificationId: '',
  manualEvidence: '',
  applicantNotes: '',
};

/** What the organizer page shows again after a Discord check, which leaves the site. */
export interface OrganizerReturn {
  /** The selected tab: an organization's slug or one of the fixed views. */
  view: string;
  form: OrgRequestForm;
  /** The server ID that was typed for the check. */
  guildId: string;
  /** Set when the check was started from the representative panel of the organization in `view`. */
  recheck: { evidence: string } | null;
}

export const ORGANIZER_RETURN_KEY = 'rbd:organizerReturn';

/** Kept for this browser tab only. Without storage the check still works, but the input is lost. */
export function storeOrganizerReturn(userId: string, value: OrganizerReturn): void {
  try {
    window.sessionStorage.setItem(ORGANIZER_RETURN_KEY, JSON.stringify({ v: 1, userId, ...value }));
  } catch {
    // Storage is full or disabled.
  }
}

export function clearOrganizerReturn(): void {
  try {
    window.sessionStorage.removeItem(ORGANIZER_RETURN_KEY);
  } catch {
    // Storage is disabled.
  }
}

/** Reads the kept input once. Another account's input is dropped. */
export function takeOrganizerReturn(userId: string): OrganizerReturn | null {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(ORGANIZER_RETURN_KEY) ?? 'null');
    clearOrganizerReturn();
    if (stored?.v !== 1 || stored.userId !== userId || typeof stored.view !== 'string') return null;
    return {
      view: stored.view,
      form: { ...EMPTY_ORG_REQUEST, ...stored.form },
      guildId: typeof stored.guildId === 'string' ? stored.guildId : '',
      recheck: typeof stored.recheck?.evidence === 'string' ? { evidence: stored.recheck.evidence } : null,
    };
  } catch {
    return null;
  }
}
