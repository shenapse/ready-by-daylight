import { useEffect } from 'react';
import { isRecord } from './draftStorage';
import type { GitHubSource } from './githubSource';
import type { StarterTemplate } from './starters';
import type { GitHubLink, GitHubPublishMode, GitHubSyncMode } from './types';

// Input of the project forms that is not saved yet, kept in the browser's own storage. Authorizing with
// GitHub leaves the site and may come back in another tab, and installing the App may not come back at all.
// Only input is kept: what GitHub or the server said is always read again.

/** Long enough for somebody else to approve the installation of the App. */
export const FORM_DRAFT_TTL_MS = 24 * 60 * 60_000;
const PREFIX = 'rbd:formDraft:';

/** Each account has its own input for each form, also where several people share a browser. */
export const formDraftKey = (userId: string, target: string): string => `${PREFIX}${userId}:${target}`;

/** `undefined` is the person themselves. */
export const createTarget = (orgSlug: string | undefined): string => (orgSlug === undefined ? 'create' : `create:${orgSlug}`);
export const settingsTarget = (projectId: string): string => `project:${projectId}:settings`;
export const sourceTarget = (projectId: string): string => `project:${projectId}:source`;
export const modesTarget = (projectId: string): string => `project:${projectId}:modes`;

const parse = (text: string | null): Record<string, unknown> | null => {
  try {
    const stored: unknown = JSON.parse(text ?? 'null');
    return isRecord(stored) ? stored : null;
  } catch {
    return null;
  }
};

function isCurrent(stored: Record<string, unknown> | null): boolean {
  if (stored?.v !== 1 || typeof stored.savedAt !== 'number') return false;
  const age = Date.now() - stored.savedAt;
  return age >= 0 && age <= FORM_DRAFT_TTL_MS;
}

/** Forgets what is too old, whichever form it belongs to: nobody may ever open that form again. */
function removeExpired(storage: Storage): void {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) if (key?.startsWith(PREFIX) && !isCurrent(parse(storage.getItem(key)))) storage.removeItem(key);
}

function loadFormDraft(userId: string, target: string): Record<string, unknown> | null {
  try {
    const storage = window.localStorage;
    removeExpired(storage);
    const value = parse(storage.getItem(formDraftKey(userId, target)))?.value;
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** Keeps the input, or forgets it for `null`. Without storage the forms still work, but the input is lost. */
export function storeFormDraft(userId: string, target: string, value: object | null): void {
  if (!userId) return;
  try {
    const key = formDraftKey(userId, target);
    if (value) window.localStorage.setItem(key, JSON.stringify({ v: 1, savedAt: Date.now(), value }));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage is full or disabled.
  }
}

/** For a project that is gone. */
export function clearProjectFormDrafts(userId: string, projectId: string): void {
  for (const target of [settingsTarget, sourceTarget, modesTarget]) storeFormDraft(userId, target(projectId), null);
}

/** Keeps the input of a form while it changes; `null` while there is nothing to lose. */
export function useKeptInput(userId: string, target: string, value: object | null): void {
  const text = JSON.stringify(value);
  useEffect(() => storeFormDraft(userId, target, JSON.parse(text)), [userId, target, text]);
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function sourceOf(value: unknown): GitHubSource | null {
  if (!isRecord(value)) return null;
  const { repository, branch, directory } = value;
  if (typeof repository !== 'string' || typeof branch !== 'string' || typeof directory !== 'string') return null;
  return { repository, branch, directory };
}

// --- Creating a project --------------------------------------------------------------

export interface CreateDraft {
  name: string;
  /** `null` while it follows the name. */
  slug: string | null;
  template: StarterTemplate | null;
  /** The published ruleset to start from. */
  base: string;
  /** `null` until it is chosen: the form then follows what GitHub lists. */
  source: GitHubSource | null;
  /** The browser left for GitHub from this form. */
  left?: boolean;
}

const TEMPLATES: readonly unknown[] = ['live', 'empty', 'published', 'sample', 'zip', 'github'] satisfies StarterTemplate[];

export function loadCreateDraft(userId: string, orgSlug: string | undefined): CreateDraft | null {
  const value = loadFormDraft(userId, createTarget(orgSlug));
  return (
    value && {
      name: textOf(value.name),
      slug: textOrNull(value.slug),
      template: TEMPLATES.includes(value.template) ? (value.template as StarterTemplate) : null,
      base: textOf(value.base),
      source: sourceOf(value.source),
      left: value.left === true,
    }
  );
}

// --- Settings of a project -----------------------------------------------------------

export interface SettingsDraft {
  /** `null` while it is the saved one. */
  name: string | null;
  copyOrg: string;
  copySlug: string;
}

export function loadSettingsDraft(userId: string, projectId: string): SettingsDraft | null {
  const value = loadFormDraft(userId, settingsTarget(projectId));
  return value && { name: textOrNull(value.name), copyOrg: textOf(value.copyOrg), copySlug: textOf(value.copySlug) };
}

// --- The GitHub tab of a project -----------------------------------------------------

export interface GitHubModes {
  syncMode: GitHubSyncMode;
  publishMode: GitHubPublishMode;
}

/** What the input was made for. Input for a link that somebody has changed since is not shown again. */
export const linkBase = (link: GitHubLink | null): string =>
  link ? JSON.stringify([link.id, link.syncMode, link.publishMode]) : '';

/** Only modes that can still be chosen. */
function modesOf(value: unknown, canAutoPublish: boolean): GitHubModes | null {
  if (!isRecord(value)) return null;
  const { syncMode, publishMode } = value;
  if (syncMode !== 'push' && syncMode !== 'manual') return null;
  if (publishMode !== 'manual' && publishMode !== 'push' && publishMode !== 'release') return null;
  if (publishMode !== 'manual' && !canAutoPublish) return null;
  return publishMode === 'push' && syncMode !== 'push' ? null : { syncMode, publishMode };
}

export interface SourceDraft {
  source: GitHubSource | null;
  modes: GitHubModes | null;
}

interface LinkState {
  link: GitHubLink | null;
  canAutoPublish: boolean;
}

/** While a link exists, there is one exactly as long as the form for changing its source is open. */
export function loadSourceDraft(userId: string, projectId: string, { link, canAutoPublish }: LinkState): SourceDraft | null {
  const value = loadFormDraft(userId, sourceTarget(projectId));
  if (value?.base !== linkBase(link)) return null;
  return { source: sourceOf(value.source), modes: modesOf(value.modes, canAutoPublish) };
}

export function loadModesDraft(userId: string, projectId: string, { link, canAutoPublish }: LinkState): GitHubModes | null {
  const value = loadFormDraft(userId, modesTarget(projectId));
  return value?.base === linkBase(link) ? modesOf(value.modes, canAutoPublish) : null;
}
