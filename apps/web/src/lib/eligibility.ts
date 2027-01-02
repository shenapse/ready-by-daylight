import { useCallback } from 'react';
import { useI18n } from '../i18n';
import { ApiClientError, isUnanswered } from './api';
import type { Eligibility, EligibilityUnmetReason, OrgRepresentativeStatus } from './types';

export const formatDate = (timestamp: number | null | undefined, locale: string): string =>
  timestamp == null
    ? '—'
    : new Date(timestamp).toLocaleDateString(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });

/** To the minute, in the language of the page. */
export const formatDateTime = (timestamp: number, locale: string): string =>
  new Date(timestamp).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** One localized, actionable sentence per unmet requirement. */
export function describeUnmetReason(
  reason: EligibilityUnmetReason,
  t: Translate,
  locale: string,
): string {
  if (reason.code === 'account_too_new') {
    return t('eligibility.reason.account_too_new', {
      required: reason.requiredDays ?? 0,
      current: reason.currentDays ?? 0,
      date: formatDate(reason.eligibleAt, locale),
    });
  }
  return t(`eligibility.reason.${reason.code}`);
}

export function describeRepresentative(rep: Pick<OrgRepresentativeStatus, 'status'>, t: Translate): string {
  return t(`eligibility.representative.status.${rep.status}`);
}

/** Server errors with their own `error.<code>` text; others show the server's message. */
export const LOCALIZED_ERRORS: ReadonlySet<string> = new Set([
  'project_changed',
  'project_inactive',
  'project_github_managed',
  'project_limit_reached',
  'project_exists',
  'project_too_large',
  'source_invalid',
  'baseline_invalid',
  'snapshot_in_use',
  'event_conflict',
  'settings_changed',
  'settings_version_required',
  'event_managed_by_project',
  'event_archived',
  'event_hidden',
  'event_quota_exceeded',
  'update_too_soon',
  'hotfix_changed',
  'hotfix_unchanged',
  'publish_conflict',
  'version_exists',
  'version_tag_required',
  'candidate_expired',
  'auto_publish_confirmation_required',
  'approval_outdated',
  'release_publishing_off',
  'link_paused',
  'github_unavailable',
  'github_access_unproven',
  'installation_unavailable',
  'repository_access_lost',
  'ref_not_found',
  'directory_not_found',
  'missing_manifest',
  'project_not_created',
  'cross_owner_publication',
  'too_many_tokens',
  'rate_limited',
  'account_suspended',
  'account_changed',
  'confirmation_mismatch',
  'last_admin',
  'owns_organization',
  'not_found',
  'event_expired',
  'payload_too_large',
  'human_verification_required',
  'human_verification_failed',
  'already_reported',
  'org_suspended',
  'no_hotfix',
  'already_member',
  'watchlist_limit_exceeded',
  'build_limit_exceeded',
  'webhook_limit_exceeded',
  'member_limit_exceeded',
  'invite_unavailable',
  'project_editor_only',
  'project_owner_suspended',
  'invalid_webhook_url',
  'target_unavailable',
  'build_changed',
  'gallery_changed',
  'gallery_unsupported',
  'gallery_hidden',
  'gallery_not_published',
  'gallery_field_not_allowed',
  'evaluation_conflict',
  'internal_error',
]);

/** Localized error text for toasts, including eligibility reasons the server returned. */
export function useErrorMessage(): (error: unknown, fallback: string) => string {
  const { t, locale } = useI18n();
  return useCallback(
    (error: unknown, fallback: string) => {
      if (error instanceof ApiClientError) {
        const eligibility: Eligibility | undefined = error.details?.eligibility;
        if (eligibility && eligibility.unmet.length > 0) {
          const reasons = eligibility.unmet.map((r) => describeUnmetReason(r, t, locale)).join(' ');
          const key =
            error.code === 'target_eligibility_unmet' || error.code === 'applicant_ineligible'
              ? 'eligibility.blockedTarget'
              : 'eligibility.blocked';
          return t(key, { reasons });
        }
        if (error.details?.representative) {
          return describeRepresentative(error.details.representative, t);
        }
        if (error.code === 'guild_verification_required') {
          return t('eligibility.guild.required');
        }
        if (error.code === 'export_policy_conflict') {
          return t('publication.export.conflict');
        }
        if (error.code === 'representative_review_stale') {
          return t('admin.rechecks.stale');
        }
        if (error.code === 'ownership_changed') {
          return t('organizer.members.ownershipChanged');
        }
        if (LOCALIZED_ERRORS.has(error.code)) {
          return t(`error.${error.code}`, {
            time: error.details?.nextUpdateAt ? new Date(error.details.nextUpdateAt).toLocaleTimeString(locale) : '—',
          });
        }
        if (isUnanswered(error)) return t('error.unanswered');
        return error.message;
      }
      // Browsers word a failed connection differently, and always in English.
      if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return t('error.network');
      return error instanceof Error ? error.message : fallback;
    },
    [t, locale],
  );
}
