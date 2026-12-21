import { useCallback } from 'react';
import { useI18n } from '../i18n';
import { ApiClientError } from './api';
import type { Eligibility, EligibilityUnmetReason, OrgRepresentativeStatus } from './types';

export const formatDate = (timestamp: number | null | undefined, locale: string): string =>
  timestamp == null
    ? '—'
    : new Date(timestamp).toLocaleDateString(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });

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

export function describeRepresentative(rep: OrgRepresentativeStatus, t: Translate): string {
  return t(`eligibility.representative.status.${rep.status}`);
}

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
        if (error.code === 'representative_review_stale') {
          return t('admin.rechecks.stale');
        }
        if (error.code === 'ownership_changed') {
          return t('organizer.members.ownershipChanged');
        }
        return error.message;
      }
      return error instanceof Error ? error.message : fallback;
    },
    [t, locale],
  );
}
