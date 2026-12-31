import React from 'react';
import { RBD_COMMIT, RBD_VERSION } from '@rbd/core';
import { Link } from '@tanstack/react-router';
import { useI18n } from '../i18n';
import { CONTACT_URL, docsUrl, ISSUES_URL, RELEASE_NOTES_URL, REPOSITORY_URL } from '../lib/site';

const LINK = 'underline-offset-2 hover:text-slate-200 hover:underline';

export function SiteFooter({ inAuthoring = false }: { inAuthoring?: boolean }): React.JSX.Element {
  const { t, locale } = useI18n();
  return (
    // The bottom padding keeps it above the fixed navigation on phones.
    <footer className="border-t border-slate-800/90 px-3 pb-24 pt-5 text-xs text-slate-400 sm:px-5 lg:pb-6">
      <div className="mx-auto max-w-7xl space-y-3">
        <p className="max-w-4xl leading-relaxed">{t('footer.unofficial')}</p>
        <nav aria-label={t('footer.label')} className="flex flex-wrap gap-x-4 gap-y-2">
          {inAuthoring && (
            /* A separate static site (apps/docs), so not a router link. */
            <a href={docsUrl('', locale)} className={LINK}>
              {t('footer.docs')}
            </a>
          )}
          <Link to="/terms" className={LINK}>
            {t('legal.terms')}
          </Link>
          <Link to="/privacy" className={LINK}>
            {t('legal.privacy')}
          </Link>
          <a href={CONTACT_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
            {t('footer.contact')}
          </a>
          <a href={ISSUES_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
            {t('footer.reportBug')}
          </a>
          <a href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
            {t('footer.source')}
          </a>
          <a
            href={RELEASE_NOTES_URL}
            target="_blank"
            rel="noopener noreferrer"
            title={RBD_COMMIT ? t('footer.build', { commit: RBD_COMMIT.slice(0, 7) }) : undefined}
            className={LINK}
          >
            {t('footer.releaseNotes', { version: RBD_VERSION })}
          </a>
        </nav>
      </div>
    </footer>
  );
}

/** Shown next to every Discord login. */
export function LoginTerms(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <p className="text-xs text-slate-400">
      {t('legal.loginNote')}{' '}
      <Link to="/terms" className="text-sky-400 underline underline-offset-2 hover:text-sky-300">
        {t('legal.terms')}
      </Link>
      {' · '}
      <Link to="/privacy" className="text-sky-400 underline underline-offset-2 hover:text-sky-300">
        {t('legal.privacy')}
      </Link>
    </p>
  );
}
