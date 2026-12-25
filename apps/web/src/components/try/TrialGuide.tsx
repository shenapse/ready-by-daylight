import React, { useEffect, useState } from 'react';
import { CheckCircle2, FilePenLine, RotateCcw, Upload } from 'lucide-react';
import { getCatalog } from '@rbd/catalog';
import { entityName } from '@rbd/core';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { DEMO_EXAMPLE } from '../../lib/demoSandbox';
import type { PreviewSearch } from '../../lib/projectPreview';
import type { TrialOrigin } from '../../lib/trial';
import { DocsLink } from '../DocsLink';
import { Button, Panel, ZipButton } from '../ui';

const SAMPLE_PERK: Partial<PreviewSearch> = { tab: 'equipment', category: 'survivor_perks', entity: DEMO_EXAMPLE.bannedPerk };

const STEPS: readonly { key: 'edit' | 'player' | 'changes'; go: Partial<PreviewSearch> }[] = [
  { key: 'edit', go: { ...SAMPLE_PERK, mode: undefined } },
  { key: 'player', go: { ...SAMPLE_PERK, mode: 'player' } },
  { key: 'changes', go: { tab: 'changes', mode: undefined } },
];

/** What this page is, three things to try first, and what to start from. */
export function TrialGuide({
  origin,
  banned,
  restored,
  search,
  onGo,
  onOpen,
  onRestart,
}: {
  origin: TrialOrigin;
  /** The draft has added the example perk to the General bans. */
  banned: boolean;
  /** The files come from an earlier visit. */
  restored: boolean;
  search: PreviewSearch;
  onGo: (next: Partial<PreviewSearch>) => void;
  onOpen: (file: File) => void;
  onRestart: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const perk = entityName(getCatalog(), 'survivor_perks', DEMO_EXAMPLE.bannedPerk, gameLocale);
  // Looking at the result counts only once there is one, and no longer when it is taken back.
  const [seen, setSeen] = useState({ player: false, changes: false });
  const player = banned && search.mode === 'player';
  const changes = banned && search.mode !== 'player' && search.tab === 'changes';
  useEffect(() => {
    if (!banned) setSeen({ player: false, changes: false });
    else if (player || changes) setSeen((current) => ({ player: current.player || player, changes: current.changes || changes }));
  }, [banned, player, changes]);
  const done = { edit: banned, player: banned && seen.player, changes: banned && seen.changes };
  return (
    <Panel
      title={t('try.heading')}
      icon={FilePenLine}
      description={t(restored ? 'try.restoredIntro' : origin === 'zip' ? 'try.zipIntro' : 'try.intro')}
    >
      <ol className="grid gap-2 sm:grid-cols-3">
        {STEPS.map(({ key, go }, index) => (
          <li key={key} className="flex gap-2.5 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
            {done[key] ? (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" aria-label={t('try.step.done')} />
            ) : (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-700 font-bold text-slate-100">{index + 1}</span>
            )}
            <div className="min-w-0 space-y-1.5">
              <p className="font-bold text-slate-100">{t(`try.step.${key}.title`)}</p>
              <p className="leading-relaxed text-slate-400">{t(`try.step.${key}.body`, { perk })}</p>
              <Button tone={done[key] ? 'plain' : 'info'} onClick={() => onGo(go)}>
                {t(`try.step.${key}.go`)}
              </Button>
            </div>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <ZipButton tone="plain" icon={Upload} label={t('try.open')} onFile={onOpen} />
        <Button icon={RotateCcw} onClick={onRestart}>
          {t('try.restart')}
        </Button>
        <DocsLink page="concepts/mental-model/" label={t('docs.mentalModelLink')} className="ml-auto" />
      </div>
    </Panel>
  );
}
