import { docsUrl as localizedDocsUrl } from './docs';

export const REPOSITORY_URL = 'https://github.com/shenapse/ready-by-daylight';

/** Where users reach the operator: the service's Discord community. Shown in the footer, the terms and the privacy policy. */
export const CONTACT_URL = 'https://discord.gg/C6WepHbntZ';

/** Public bug reports and feature requests. */
export const ISSUES_URL = `${REPOSITORY_URL}/issues`;

/** What each version changed. Lists the releases, so it works for a version that has none yet. */
export const RELEASE_NOTES_URL = `${REPOSITORY_URL}/releases`;

/** GitHub's form for reporting a vulnerability privately. Needs "Private vulnerability reporting" in the repository settings. */
export const SECURITY_URL = `${REPOSITORY_URL}/security/advisories/new`;

/** Operator name shown in the terms and the privacy policy. */
export const OPERATOR_NAME = 'shenapse';

/** The hands-on introduction for people who write rules, in the documentation. */
export const TUTORIAL_PAGE = 'guides/author-tutorial/';

/**
 * Builds a URL into the static documentation site (`apps/docs`, served at `/docs/`).
 * Pass a path relative to the docs root, e.g. `''`, `'schema/overview/'`, or `'reference/diagnostics/#unknown_slug'`.
 */
export function docsUrl(page = '', locale?: string): string {
  return localizedDocsUrl(locale, page.replace(/^\/+/, ''));
}
