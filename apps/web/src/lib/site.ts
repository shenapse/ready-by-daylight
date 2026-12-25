export const REPOSITORY_URL = 'https://github.com/shenapse/ready-by-daylight';

/** Where people reach the operator for public issues. Shown in the footer, the terms and the privacy policy. */
export const CONTACT_URL = `${REPOSITORY_URL}/issues`;

/** GitHub's form for reporting a vulnerability privately. Needs "Private vulnerability reporting" in the repository settings. */
export const SECURITY_URL = `${REPOSITORY_URL}/security/advisories/new`;

/** Operator name shown in the terms and the privacy policy. */
export const OPERATOR_NAME = 'shenapse';

/** Operator's Discord contact for private inquiries (moderation appeals, privacy requests). */
export const OPERATOR_DISCORD = 'TODO: @operator-discord-handle';

/**
 * Builds a URL into the static documentation site (`apps/docs`, served at `/docs/`).
 * Pass a path relative to the docs root, e.g. `''`, `'schema/overview/'`, or `'reference/diagnostics/#unknown_slug'`.
 */
export function docsUrl(page = '', locale?: string): string {
  const base = locale === 'ja' ? '/docs/ja/' : '/docs/';
  const normalized = page.replace(/^\/+/, '');
  return normalized ? `${base}${normalized}` : base;
}
