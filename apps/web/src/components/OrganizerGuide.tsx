import React from 'react';
import { Link } from '@tanstack/react-router';
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Bot,
  BookOpen,
  Boxes,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  EyeOff,
  FileArchive,
  FileCode2,
  FilePenLine,
  FileText,
  GitBranch,
  Layers,
  Link2,
  ListChecks,
  LogIn,
  type LucideIcon,
  MessageSquareText,
  MousePointerClick,
  Rocket,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { docsUrl } from '../lib/docs';
import { TUTORIAL_PAGE } from '../lib/site';
import { LoginTerms } from './SiteFooter';

type Accent = 'sky' | 'amber' | 'emerald';

/** Static class names per accent, so Tailwind can see every one of them. */
const ACCENT: Record<Accent, { text: string; chip: string; icon: string; glow: string }> = {
  sky: {
    text: 'text-sky-300',
    chip: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
    icon: 'bg-sky-500/10 text-sky-300 ring-sky-500/25',
    glow: 'from-sky-500/10',
  },
  amber: {
    text: 'text-amber-300',
    chip: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
    icon: 'bg-amber-500/10 text-amber-300 ring-amber-500/25',
    glow: 'from-amber-500/10',
  },
  emerald: {
    text: 'text-emerald-300',
    chip: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    icon: 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/25',
    glow: 'from-emerald-500/10',
  },
};

const PIPELINE: readonly { key: string; icon: LucideIcon; accent: Accent }[] = [
  { key: 'create', icon: FilePenLine, accent: 'sky' },
  { key: 'review', icon: ScanSearch, accent: 'amber' },
  { key: 'publish', icon: Rocket, accent: 'emerald' },
];

const METHODS: readonly { key: string; icon: LucideIcon }[] = [
  { key: 'gui', icon: MousePointerClick },
  { key: 'ai', icon: Bot },
  { key: 'git', icon: GitBranch },
];

const SCALES: readonly { key: string; icon: LucideIcon; accent: Accent }[] = [
  { key: 'event', icon: CalendarClock, accent: 'sky' },
  { key: 'org', icon: Trophy, accent: 'emerald' },
];

const REQUIREMENTS = ['discord', 'event', 'org', 'roles'] as const;

const DOCS: readonly { key: string; page: string; icon: LucideIcon }[] = [
  { key: 'tutorial', page: TUTORIAL_PAGE, icon: ListChecks },
  { key: 'workflows', page: 'guides/workflows/', icon: Layers },
  { key: 'llm', page: 'guides/llm-authoring/', icon: Bot },
  { key: 'model', page: 'concepts/mental-model/', icon: Boxes },
  { key: 'schema', page: 'schema/overview/', icon: FileCode2 },
];

const BUTTON = 'inline-flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold transition';
const PRIMARY_BUTTON = `${BUTTON} bg-sky-600 text-white shadow-lg shadow-sky-950/50 hover:bg-sky-500`;
const DISCORD_BUTTON = `${BUTTON} bg-[#5865F2] text-white hover:bg-[#4752C4]`;
const MOCK_FRAME = 'rounded-xl border border-slate-800 bg-[#0b0e16] p-4 shadow-inner shadow-black/40 sm:p-5';

function EditorButton(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Link to="/editor" className={PRIMARY_BUTTON}>
      <FilePenLine className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{t('organizerGuide.ctaEditor')}</span>
    </Link>
  );
}

function DiscordButton(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <a href="/api/auth/discord" className={DISCORD_BUTTON}>
      <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{t('organizer.loginDiscord')}</span>
    </a>
  );
}

function TutorialLink(): React.JSX.Element {
  const { t, locale } = useI18n();
  return (
    // A separate static site (apps/docs), so not a router link.
    <a
      href={docsUrl(locale, TUTORIAL_PAGE)}
      className="inline-flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-bold text-amber-200 transition hover:border-amber-400 hover:bg-amber-500/20 hover:text-white"
    >
      <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{t('organizerGuide.ctaTutorial')}</span>
      <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </a>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <h2 className="text-lg font-black text-white sm:text-xl">{children}</h2>;
}

/**
 * Lines from evenly spaced sources above down to one point below.
 * Stretches to its container, so it lines up with a grid of `sources` equal columns.
 */
function Converge({ sources, className }: { sources: number; className: string }): React.JSX.Element {
  const starts = Array.from({ length: sources }, (_, index) => ((index + 0.5) / sources) * 300);
  return (
    <svg
      viewBox="0 0 300 40"
      preserveAspectRatio="none"
      className={`h-8 w-full ${className}`}
      fill="none"
      aria-hidden="true"
    >
      {starts.map((x) => (
        <path
          key={x}
          d={`M${x} 0 C${x} 24 150 14 150 40`}
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray="4 4"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

/** Two easy inputs (a sentence for an AI, clicks in the GUI) become one small readable file. */
function CreateVisual(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className={MOCK_FRAME} aria-hidden="true">
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-sky-300">
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            AI (MCP)
          </span>
          <p className="flex-1 rounded-xl rounded-tl-sm border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-xs leading-relaxed text-sky-100">
            {t('organizerGuide.create.visualPrompt')}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-300">
            <MousePointerClick className="h-3.5 w-3.5 shrink-0" />
            {t('organizerGuide.create.visualGuiTag')}
          </span>
          <div className="flex flex-1 flex-col justify-center gap-2 rounded-xl border border-slate-700 bg-[#161b2b] px-3 py-2">
            <div className="flex gap-1">
              {['S', 'A', 'B'].map((tier) => (
                <span
                  key={tier}
                  className={`flex h-6 w-7 items-center justify-center rounded-md text-[11px] font-black ${
                    tier === 'S' ? 'bg-sky-500 text-white' : 'bg-slate-800 text-slate-500'
                  }`}
                >
                  {tier}
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <span className="flex h-4 w-7 items-center justify-end rounded-full bg-emerald-500/80 px-0.5">
                <span className="h-3 w-3 rounded-full bg-white" />
              </span>
              <span className="h-1.5 flex-1 rounded-full bg-slate-700" />
            </div>
            <div className="flex items-center gap-2">
              <span className="flex h-4 w-7 items-center rounded-full bg-slate-700 px-0.5">
                <span className="h-3 w-3 rounded-full bg-slate-400" />
              </span>
              <span className="h-1.5 w-2/3 rounded-full bg-slate-700" />
            </div>
          </div>
        </div>
      </div>

      <Converge sources={2} className="text-sky-500/60" />

      <div className="overflow-hidden rounded-xl border border-slate-700 bg-[#070a10]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-300">
            <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            the_nurse.yaml
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
            <Check className="h-3 w-3 shrink-0" />
            {t('organizerGuide.create.visualReadableTag')}
          </span>
        </div>
        <pre className="overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-slate-300">
          <span className="text-sky-300">killer</span>: the_nurse{'\n'}
          <span className="text-sky-300">team_constraints</span>:{'\n'}
          {'  '}
          <span className="text-sky-300">item_type_caps</span>:{'\n'}
          {'    '}
          <span className="text-sky-300">flashlight</span>: <span className="text-amber-300">1</span>
        </pre>
      </div>
    </div>
  );
}

/** A miniature of the review screen: what became allowed, whom it affects, a share link, and the publish bar. */
function ReviewVisual(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className={MOCK_FRAME} aria-hidden="true">
      <div className="overflow-hidden rounded-xl border border-slate-700 bg-[#111623]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
          <span className="flex gap-1.5">
            <span className="h-2 w-2 rounded-full bg-slate-700" />
            <span className="h-2 w-2 rounded-full bg-slate-700" />
            <span className="h-2 w-2 rounded-full bg-slate-700" />
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[10px] font-bold text-sky-300">
            <Link2 className="h-3 w-3 shrink-0" />
            {t('organizerGuide.review.visualShareLink')}
          </span>
        </div>

        <div className="space-y-2.5 p-3">
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-200">
                <Zap className="h-3.5 w-3.5 shrink-0" />
                {t('organizerGuide.review.visualNewlyAllowed')}
              </span>
              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                {t('organizerGuide.review.visualDiffCount')}
              </span>
            </div>
            <div className="mt-2 flex items-center gap-2">
              <span className="font-mono text-xs font-bold text-emerald-400">+</span>
              <span className="h-5 w-5 rounded bg-amber-500/25" />
              <span className="h-1.5 w-2/5 rounded-full bg-amber-200/40" />
            </div>
          </div>
          {['w-1/2', 'w-1/3'].map((width, index) => (
            <div key={width} className="flex items-center gap-2 px-2.5">
              <span className={`font-mono text-xs font-bold ${index === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {index === 0 ? '+' : '−'}
              </span>
              <span className="h-5 w-5 rounded bg-slate-800" />
              <span className={`h-1.5 rounded-full bg-slate-700 ${width}`} />
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-800 bg-[#0d111b] px-3 py-2.5">
          <span className="inline-flex items-center gap-1.5 text-emerald-400">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span className="h-1.5 w-10 rounded-full bg-emerald-500/40" />
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {t('organizerGuide.review.visualApproved')}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Every source lands in the same live ruleset, with hotfixes and visibility layered on it. */
function PublishVisual(): React.JSX.Element {
  const { t } = useI18n();
  const sources: readonly { label: string; icon: LucideIcon }[] = [
    { label: 'Web / MCP', icon: MousePointerClick },
    { label: '.zip', icon: FileArchive },
    { label: 'GitHub', icon: GitBranch },
  ];
  return (
    <div className={MOCK_FRAME} aria-hidden="true">
      <div className="grid grid-cols-3 gap-2">
        {sources.map(({ label, icon: Icon }) => (
          <span
            key={label}
            className="flex flex-col items-center gap-1.5 rounded-xl border border-slate-700 bg-[#161b2b] px-2 py-2.5 text-center text-[11px] font-bold text-slate-200"
          >
            <Icon className="h-4 w-4 shrink-0 text-slate-400" />
            {label}
          </span>
        ))}
      </div>

      <Converge sources={3} className="text-emerald-500/60" />

      <div className="mx-auto flex w-fit max-w-full items-center gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 shadow-lg shadow-emerald-950/40">
        <span className="relative flex h-2.5 w-2.5 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:animate-none" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
        </span>
        <Rocket className="h-4 w-4 shrink-0 text-emerald-300" />
        <span className="font-mono text-xs font-bold text-emerald-100">my-league · v1.2.0</span>
      </div>

      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-bold text-amber-200">
          <Zap className="h-3 w-3 shrink-0" />
          {t('organizerGuide.publish.hotfixTitle')}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-600 bg-slate-800/60 px-2.5 py-1 text-[11px] font-bold text-slate-200">
          <EyeOff className="h-3 w-3 shrink-0" />
          {t('organizerGuide.publish.visibilityTitle')}
        </span>
      </div>
    </div>
  );
}

interface PillarProps {
  /** Key under `organizerGuide`. */
  name: string;
  accent: Accent;
  points: readonly { key: string; icon: LucideIcon }[];
  visual: React.ReactNode;
  /** Puts the diagram on the left from the `md` breakpoint up. */
  flip?: boolean;
  action?: React.ReactNode;
}

function Pillar({ name, accent, points, visual, flip = false, action }: PillarProps): React.JSX.Element {
  const { t } = useI18n();
  const tone = ACCENT[accent];
  return (
    <article
      className={`grid items-center gap-6 rounded-2xl border border-slate-800 bg-gradient-to-br ${tone.glow} via-[#111623] via-30% to-[#111623] p-5 sm:p-7 md:grid-cols-2 md:gap-8`}
    >
      <div className={flip ? 'md:order-2' : ''}>
        <p
          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-black uppercase tracking-wider ${tone.chip}`}
        >
          {t(`organizerGuide.${name}.badge`)}
        </p>
        <h3 className="mt-3 text-lg font-black leading-snug text-white sm:text-xl">
          {t(`organizerGuide.${name}.title`)}
        </h3>
        <ul className="mt-5 space-y-4">
          {points.map(({ key, icon: Icon }) => (
            <li key={key} className="flex gap-3">
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ring-1 ${tone.icon}`}>
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <h4 className="text-sm font-bold text-slate-100">{t(`organizerGuide.${name}.${key}Title`)}</h4>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  {t(`organizerGuide.${name}.${key}Body`)}
                </p>
              </div>
            </li>
          ))}
        </ul>
        {action && <div className="mt-5">{action}</div>}
      </div>
      <div className={`min-w-0 ${flip ? 'md:order-1' : ''}`}>{visual}</div>
    </article>
  );
}

/** What prospective organizers see on the organizer page before they sign in. */
export function OrganizerGuide(): React.JSX.Element {
  const { t, locale } = useI18n();

  return (
    <div className="mx-auto max-w-5xl space-y-12">
      {/* Hero: the whole story in one glance, then the two ways in. */}
      <section className="rounded-2xl border border-slate-800 bg-gradient-to-b from-[#161b2b] to-[#111623] px-5 py-9 text-center shadow-xl shadow-black/40 sm:px-10 sm:py-11">
        <p className="text-xs font-bold uppercase tracking-wider text-sky-300">{t('organizerGuide.eyebrow')}</p>
        <h1 className="mx-auto mt-3 max-w-3xl text-balance text-2xl font-black leading-tight text-white sm:text-3xl">
          {t('organizerGuide.title')}
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-sm leading-relaxed text-slate-300">{t('organizerGuide.lead')}</p>

        <ol className="mt-8 grid items-stretch gap-2 sm:grid-cols-[1fr_auto_1fr_auto_1fr] sm:gap-3">
          {PIPELINE.map(({ key, icon: Icon, accent }, index) => (
            <React.Fragment key={key}>
              {index > 0 && (
                <li className="flex items-center justify-center text-slate-600" aria-hidden="true">
                  <ArrowDown className="h-4 w-4 sm:hidden" />
                  <ArrowRight className="hidden h-5 w-5 sm:block" />
                </li>
              )}
              <li className="flex items-center gap-3 rounded-xl border border-slate-800 bg-[#0d111b] px-4 py-3.5 text-left sm:flex-col sm:gap-2.5 sm:px-3 sm:py-5 sm:text-center">
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ring-1 ${ACCENT[accent].icon}`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-sm font-bold text-white">{t(`organizerGuide.pipeline.${key}.label`)}</p>
                  <p className={`mt-1 text-[11px] font-semibold leading-relaxed ${ACCENT[accent].text}`}>
                    {t(`organizerGuide.pipeline.${key}.hint`)}
                  </p>
                </div>
              </li>
            </React.Fragment>
          ))}
        </ol>

        <div className="mt-8 flex flex-col items-center gap-3">
          <div className="flex flex-wrap justify-center gap-2.5">
            <EditorButton />
            <DiscordButton />
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-slate-400">{t('organizerGuide.ctaNote')}</p>
          <TutorialLink />
          <LoginTerms />
        </div>
      </section>

      {/* Three pillars */}
      <section className="space-y-4">
        <SectionHeading>{t('organizerGuide.pillarsHeading')}</SectionHeading>
        <Pillar
          name="create"
          accent="sky"
          points={[
            { key: 'ai', icon: MessageSquareText },
            { key: 'gui', icon: MousePointerClick },
            { key: 'readable', icon: FileText },
          ]}
          visual={<CreateVisual />}
        />
        <Pillar
          name="review"
          accent="amber"
          flip
          points={[
            { key: 'preview', icon: ScanSearch },
            { key: 'tools', icon: ShieldCheck },
            { key: 'share', icon: Link2 },
          ]}
          visual={<ReviewVisual />}
          action={<TutorialLink />}
        />
        <Pillar
          name="publish"
          accent="emerald"
          points={[
            { key: 'sync', icon: GitBranch },
            { key: 'hotfix', icon: Zap },
            { key: 'visibility', icon: EyeOff },
          ]}
          visual={<PublishVisual />}
        />
      </section>

      {/* Fit: edit style and event scale */}
      <section className="space-y-6">
        <SectionHeading>{t('organizerGuide.fitHeading')}</SectionHeading>

        <div>
          <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">
            {t('organizerGuide.methodsHeading')}
          </h3>
          <div className="grid gap-3 sm:grid-cols-3">
            {METHODS.map(({ key, icon: Icon }) => (
              <div key={key} className="rounded-2xl border border-slate-800 bg-[#111623] p-4">
                <div className="flex items-start justify-between gap-2">
                  <Icon className="h-5 w-5 shrink-0 text-sky-400" aria-hidden="true" />
                  <span className="rounded-full border border-slate-700 bg-slate-800/60 px-2 py-0.5 text-[10px] font-bold text-slate-300">
                    {t(`organizerGuide.methods.${key}.tag`)}
                  </span>
                </div>
                <h4 className="mt-3 text-sm font-bold text-slate-100">{t(`organizerGuide.methods.${key}.title`)}</h4>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  {t(`organizerGuide.methods.${key}.body`)}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div>
          <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">
            {t('organizerGuide.scaleHeading')}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {SCALES.map(({ key, icon: Icon, accent }) => (
              <div key={key} className="flex gap-4 rounded-2xl border border-slate-800 bg-[#111623] p-5">
                <span
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ring-1 ${ACCENT[accent].icon}`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <span
                    className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${ACCENT[accent].chip}`}
                  >
                    {t(`organizerGuide.scale.${key}.badge`)}
                  </span>
                  <h4 className="mt-2 text-sm font-bold text-slate-100">{t(`organizerGuide.scale.${key}.title`)}</h4>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    {t(`organizerGuide.scale.${key}.body`)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <details className="group rounded-2xl border border-slate-800 bg-[#0d111b]">
          <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-2xl px-4 py-3 text-xs font-bold text-slate-300 transition hover:text-white [&::-webkit-details-marker]:hidden">
            <Users className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            <span className="flex-1">{t('organizerGuide.reqsSummary')}</span>
            <ChevronDown
              className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <ul className="space-y-2.5 border-t border-slate-800 px-4 py-4">
            {REQUIREMENTS.map((key) => (
              <li key={key} className="flex gap-2.5 text-xs leading-relaxed text-slate-300">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>{t(`organizerGuide.reqs.${key}`)}</span>
              </li>
            ))}
          </ul>
        </details>
      </section>

      {/* Docs map */}
      <section>
        <SectionHeading>
          <span className="inline-flex items-center gap-2">
            <BookOpen className="h-5 w-5 shrink-0 text-sky-400" aria-hidden="true" />
            {t('organizerGuide.docsHeading')}
          </span>
        </SectionHeading>
        <p className="mt-1.5 text-sm text-slate-400">{t('organizerGuide.docsLead')}</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {DOCS.map(({ key, page, icon: Icon }) => (
            // A separate static site (apps/docs), so not a router link.
            <a
              key={key}
              href={docsUrl(locale, page)}
              className="group flex flex-col rounded-2xl border border-slate-800 bg-[#111623] p-4 transition hover:border-sky-500/50 hover:bg-[#161b2b]"
            >
              <div className="flex items-center justify-between">
                <Icon className="h-5 w-5 text-sky-400" aria-hidden="true" />
                <ArrowUpRight
                  className="h-4 w-4 text-slate-600 transition group-hover:text-sky-300"
                  aria-hidden="true"
                />
              </div>
              <h3 className="mt-3 text-sm font-bold text-slate-100 group-hover:text-white">
                {t(`organizerGuide.docs.${key}.title`)}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">{t(`organizerGuide.docs.${key}.body`)}</p>
            </a>
          ))}
        </div>
      </section>

      {/* Closing CTA */}
      <section className="rounded-2xl border border-sky-500/25 bg-gradient-to-b from-sky-500/10 to-[#111623] px-5 py-9 text-center sm:px-10">
        <h2 className="text-xl font-black text-white sm:text-2xl">{t('organizerGuide.closingTitle')}</h2>
        <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed text-slate-300">
          {t('organizerGuide.closingBody')}
        </p>
        <div className="mt-6 flex flex-col items-center gap-3">
          <div className="flex flex-wrap justify-center gap-2.5">
            <EditorButton />
            <DiscordButton />
          </div>
          <TutorialLink />
          <LoginTerms />
        </div>
      </section>
    </div>
  );
}
