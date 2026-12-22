import React from 'react';
import { Markdown } from '../components/Markdown';
import { useI18n } from '../i18n';
import { type LegalDocument, legalDocument } from '../lib/legal';

function LegalPage({ name }: { name: LegalDocument }): React.JSX.Element {
  const { t, locale } = useI18n();
  const { text, lang } = legalDocument(name, locale);
  return (
    <article className="mx-auto max-w-3xl rounded-2xl border border-slate-800 bg-[#111623] p-5 sm:p-8">
      <h1 className="mb-4 text-xl font-black text-white sm:text-2xl">{t(`legal.${name}`)}</h1>
      <Markdown text={text} lang={lang} />
    </article>
  );
}

export const PrivacyPage = (): React.JSX.Element => <LegalPage name="privacy" />;
export const TermsPage = (): React.JSX.Element => <LegalPage name="terms" />;
