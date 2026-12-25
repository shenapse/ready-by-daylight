import React from 'react';
import { Link } from '@tanstack/react-router';
import {
  BookOpen,
  Bot,
  CheckCircle2,
  EyeOff,
  FileCode2,
  FilePenLine,
  FlaskConical,
  History,
  Image,
  LogIn,
  Upload,
  Wrench,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { docsUrl } from '../lib/site';
import { DocsLink } from './DocsLink';
import { LoginTerms } from './SiteFooter';

const FILE_TREE = `my-league/
├── manifest.yaml        # name, version, languages
├── pool.yaml            # chapters & content in play
├── general.yaml         # rules every killer shares
├── groups/
│   ├── assignment.yaml  # which killer is in which group
│   └── s-tier.yaml      # extra rules for one group
├── killers/
│   └── the_nurse.yaml   # extra rules for one killer
└── changelog/v1.1.0.md`;

const KILLER_SAMPLE = `# general.yaml: one ban covers every killer, except where an exception says otherwise
survivor:
  perks:
    blacklist:
      - slug: deliverance
        except: [{ killer: the_nurse }]   # early double downs

# killers/the_nurse.yaml
killer: the_nurse

notes:
  en: "Common add-ons only."
  ja: "コモンのアドオンのみ使用可能。"

power_addons:
  whitelist: [plaid_flannel, wooden_horse]

team_constraints:
  item_type_caps:
    flashlight: 1   # blinds are easy after a fatigue`;

const STEPS = [
  { key: 'step1', icon: FileCode2 },
  { key: 'step2', icon: CheckCircle2 },
  { key: 'step3', icon: Upload },
  { key: 'step4', icon: History },
] as const;

const PLAYER_VIEWS = [
  { key: 'rules', icon: BookOpen },
  { key: 'crafter', icon: Wrench },
  { key: 'sheet', icon: Image },
  { key: 'visibility', icon: EyeOff },
] as const;

const START_ITEMS = ['discord', 'temporary', 'register', 'invite', 'local'] as const;

function CallToAction(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex flex-wrap justify-center gap-2.5">
        <Link
          to="/try"
          className="inline-flex items-center gap-2 rounded-xl bg-sky-700 px-5 py-3 text-sm font-bold text-white transition hover:bg-sky-600"
        >
          <FilePenLine className="h-4 w-4" />
          <span>{t('organizerGuide.ctaTry')}</span>
        </Link>
        <Link
          to="/sandbox"
          className="inline-flex items-center gap-2 rounded-xl bg-sky-700 px-5 py-3 text-sm font-bold text-white transition hover:bg-sky-600"
        >
          <FlaskConical className="h-4 w-4" />
          <span>{t('organizerGuide.ctaSandbox')}</span>
        </Link>
        <a
          href="/api/auth/discord"
          className="inline-flex items-center gap-2 rounded-xl bg-[#5865F2] px-5 py-3 text-sm font-bold text-white transition hover:bg-[#4752C4]"
        >
          <LogIn className="h-4 w-4" />
          <span>{t('organizer.loginDiscord')}</span>
        </a>
      </div>
      <p className="max-w-2xl text-xs leading-relaxed text-slate-400">{t('organizerGuide.ctaDemoNote')}</p>
      <LoginTerms />
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <h2 className="mb-3 text-base font-bold text-slate-100 sm:text-lg">{children}</h2>;
}

/** What prospective organizers see on the organizer page before they sign in. */
export function OrganizerGuide(): React.JSX.Element {
  const { t, locale } = useI18n();

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      {/* Hero */}
      <section className="rounded-2xl border border-slate-800 bg-gradient-to-b from-[#161b2b] to-[#111623] px-5 py-8 text-center shadow-xl shadow-black/40 sm:px-10">
        <p className="text-xs font-bold uppercase tracking-wider text-sky-300">
          {t('organizerGuide.eyebrow')}
        </p>
        <h1 className="mt-2 text-xl font-black text-white sm:text-2xl">{t('organizerGuide.title')}</h1>
        <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-slate-300">
          {t('organizerGuide.lead')}
        </p>
        <div className="mt-6">
          <CallToAction />
        </div>
      </section>

      {/* Workflow */}
      <section>
        <SectionHeading>{t('organizerGuide.flowHeading')}</SectionHeading>
        <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map(({ key, icon: Icon }, index) => (
            <li key={key} className="rounded-2xl border border-slate-800 bg-[#111623] p-4">
              <div className="mb-2 flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-700 text-xs font-bold text-slate-100">
                  {index + 1}
                </span>
                <Icon className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </div>
              <h3 className="text-sm font-bold text-slate-100">{t(`organizerGuide.${key}.title`)}</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                {t(`organizerGuide.${key}.body`)}
              </p>
            </li>
          ))}
        </ol>
      </section>

      {/* Ruleset files */}
      <section>
        <SectionHeading>{t('organizerGuide.yamlHeading')}</SectionHeading>
        <p className="mb-3 text-sm text-slate-400">{t('organizerGuide.yamlBody')}</p>
        <div className="grid gap-3 md:grid-cols-2">
          <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-[#070a10] p-4 font-mono text-xs leading-relaxed text-slate-300">
            {FILE_TREE}
          </pre>
          <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-[#070a10] p-4 font-mono text-xs leading-relaxed text-emerald-200">
            {KILLER_SAMPLE}
          </pre>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
          <Link
            to="/sandbox"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300 underline decoration-dotted hover:text-white"
          >
            <FlaskConical className="h-3.5 w-3.5" />
            {t('organizerGuide.yamlTry')}
          </Link>
          {/* A separate static site (apps/docs), so not a router link. */}
          <a
            href={docsUrl('', locale)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300 underline decoration-dotted hover:text-white"
          >
            <BookOpen className="h-3.5 w-3.5" />
            {t('organizerGuide.yamlDocs')}
          </a>
        </div>
      </section>

      {/* Player-facing result */}
      <section>
        <SectionHeading>{t('organizerGuide.playersHeading')}</SectionHeading>
        <div className="grid gap-3 sm:grid-cols-2">
          {PLAYER_VIEWS.map(({ key, icon: Icon }) => (
            <div key={key} className="flex gap-3 rounded-2xl border border-slate-800 bg-[#111623] p-4">
              <Icon className="mt-0.5 h-5 w-5 shrink-0 text-sky-400" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-bold text-slate-100">
                  {t(`organizerGuide.players.${key}.title`)}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  {t(`organizerGuide.players.${key}.body`)}
                </p>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-xs font-semibold">
          <Link to="/rules" className="text-sky-300 underline decoration-dotted hover:text-white">
            {t('organizerGuide.players.openRules')}
          </Link>
          <Link to="/" className="text-sky-300 underline decoration-dotted hover:text-white">
            {t('organizerGuide.players.openCrafter')}
          </Link>
        </div>
      </section>

      {/* Requirements + LLM */}
      <div className="grid gap-3 md:grid-cols-2">
        <section className="rounded-2xl border border-slate-800 bg-[#111623] p-5">
          <SectionHeading>{t('organizerGuide.startHeading')}</SectionHeading>
          <ul className="space-y-2.5">
            {START_ITEMS.map((key) => (
              <li key={key} className="flex gap-2 text-sm text-slate-300">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>{t(`organizerGuide.start.${key}`)}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-2xl border border-slate-800 bg-[#111623] p-5">
          <SectionHeading>
            <span className="inline-flex items-center gap-2">
              <Bot className="h-5 w-5 text-sky-400" aria-hidden="true" />
              {t('organizerGuide.llmHeading')}
            </span>
          </SectionHeading>
          <p className="text-sm leading-relaxed text-slate-300">{t('organizerGuide.llmBody')}</p>
          <div className="mt-3">
            <DocsLink page="guides/llm-authoring/" label={t('docs.llmLink')} />
          </div>
        </section>
      </div>

      {/* Closing CTA */}
      <section className="rounded-2xl border border-slate-800 bg-[#111623] px-5 py-6 text-center">
        <h2 className="mb-4 text-base font-bold text-slate-100">{t('organizerGuide.closingTitle')}</h2>
        <CallToAction />
      </section>
    </div>
  );
}
