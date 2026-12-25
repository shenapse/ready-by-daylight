import React, { useEffect, useMemo } from 'react';
import { Swords } from 'lucide-react';
import { useI18n } from '../../i18n';
import { Notice, Panel } from '../ui';
import { againstKiller, BuildTester, type TestBuild } from './BuildTester';
import { usePreview } from './context';
import { shownKiller } from './KillersTab';

export interface BuildTabProps {
  build: TestBuild;
  onBuild: (build: TestBuild) => void;
}

/** A loadout or a team against the rules for one killer, which is the one the other places have open. */
export function BuildTab({ build, onBuild }: BuildTabProps): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, search, go, killerName, base, comparison } = usePreview();
  const slug = useMemo(() => shownKiller(ruleset.killers, search.killer)?.killerSlug, [ruleset, search.killer]);
  // The address names the killer, so that the other places and the player view open on the same one.
  useEffect(() => {
    if (slug !== undefined && search.killer !== slug) go.select({ killer: slug });
  }, [slug, search.killer, go]);
  const before = useMemo(
    () => (base && comparison ? { ruleset: comparison.before, label: t(`workspace.snapshot.${base}`) } : null),
    [base, comparison, t],
  );
  if (slug === undefined) return <Notice>{t('common.none')}</Notice>;
  return (
    <Panel
      title={t('studio.place.build')}
      icon={Swords}
      description={t(before ? 'studio.build.noteBase' : 'studio.build.note', { killer: killerName(slug), base: before?.label ?? '' })}
    >
      <BuildTester
        ruleset={ruleset}
        value={againstKiller(build, slug)}
        onChange={onBuild}
        onKiller={(next) => next && go.select({ killer: next })}
        killerRequired
        before={before}
      />
    </Panel>
  );
}
