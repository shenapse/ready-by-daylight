import { SUPPORTED_GAME_LOCALES } from '@rbd/catalog';
import type { BalancingFileMap } from './types.js';

export const MANIFEST_PATH = 'manifest.yaml';
export const POOL_PATH = 'pool.yaml';
export const GENERAL_PATH = 'general.yaml';
export const ASSIGNMENT_PATH = 'groups/assignment.yaml';
export const CATALOG_FILE = '@rbd/catalog';
export const HOTFIX_FILE = 'hotfix';
export const WORKSPACE_FILE = 'workspace';

/** Slugs that may safely be used as a file name. */
export const SAFE_SLUG = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

export const groupPath = (groupSlug: string): string => `groups/${groupSlug}.yaml`;
export const killerPath = (killerSlug: string): string => `killers/${killerSlug}.yaml`;

/**
 * Normalizes a workspace path to relative POSIX form.
 * Returns `null` for anything that is absolute, escapes the workspace, or is otherwise unsafe.
 */
export function normalizeWorkspacePath(path: string): string | null {
  const posix = path.replaceAll('\\', '/');
  if (posix.startsWith('/') || /^[a-z]:/i.test(posix) || /[\u0000-\u001f]/.test(posix)) return null;
  const segments = posix.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0) return null;
  if (segments.some((segment) => segment === '..' || segment === '__proto__')) return null;
  return segments.join('/');
}

export type WorkspaceFileKind =
  | { kind: 'manifest' | 'pool' | 'general' | 'assignment' | 'changelog' }
  | { kind: 'group' | 'killer'; slug: string }
  | { kind: 'other' };

export function classifyPath(path: string): WorkspaceFileKind {
  if (path === MANIFEST_PATH) return { kind: 'manifest' };
  if (path === POOL_PATH) return { kind: 'pool' };
  if (path === GENERAL_PATH) return { kind: 'general' };
  if (path === ASSIGNMENT_PATH) return { kind: 'assignment' };
  const match = /^(groups|killers)\/([^/]+)\.yaml$/.exec(path);
  if (match) return { kind: match[1] === 'groups' ? 'group' : 'killer', slug: match[2]! };
  if (/^changelog\/[^/]+\.md$/.test(path)) return { kind: 'changelog' };
  return { kind: 'other' };
}

/**
 * Splits `changelog/v1.0.0.ja.md` into its version and locale. Versions contain dots themselves, so
 * only a supported locale counts as a suffix.
 */
export function parseChangelogPath(path: string): { version: string; locale?: string } {
  const name = path.replace(/^changelog\//, '').replace(/\.md$/, '');
  const locale = SUPPORTED_GAME_LOCALES.find((code) => name.endsWith(`.${code}`));
  const version = locale && name.slice(0, -locale.length - 1);
  return version ? { version, locale } : { version: name };
}

export const changelogPath = (version: string, locale?: string): string =>
  `changelog/${version}${locale ? `.${locale}` : ''}.md`;

/** Returns a copy of `files` keyed by normalized paths. Throws on unsafe paths. */
export function normalizeFileMap(files: BalancingFileMap): BalancingFileMap {
  const result: BalancingFileMap = {};
  for (const [path, content] of Object.entries(files)) {
    const normalized = normalizeWorkspacePath(path);
    if (!normalized) throw new Error(`Unsafe workspace path: ${JSON.stringify(path)}`);
    result[normalized] = content;
  }
  return result;
}
