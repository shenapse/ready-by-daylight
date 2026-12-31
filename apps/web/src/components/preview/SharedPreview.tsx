import React, { useState } from 'react';
import type { PublicRulesetProjection } from '@rbd/core';
import { useI18n } from '../../i18n';
import { defaultKillerSlug } from '../../lib/buildState';
import { mergeChangelog } from '../../lib/changelog';
import { resolveExplorerScope, RulesetExplorerView, type useExplorerState } from '../RulesetExplorerView';
import { Notice } from '../ui';
import { againstKiller, BuildTester, createTestBuild, type TestBuild } from './BuildTester';
import { Segmented } from './parts';

/**
 * What a preview link shows: the rules, and a build to try them with. The build stays in here. The rules
 * are not public, so nothing of them may reach the Build Crafter, a watchlist or a Build Sheet.
 */
export function SharedPreview({
  ruleset,
  explorer,
}: {
  ruleset: PublicRulesetProjection;
  explorer: ReturnType<typeof useExplorerState>;
}): React.JSX.Element {
  const { t } = useI18n();
  const [page, setPage] = useState<'rules' | 'build'>('rules');
  // The rules may ban the killer that a new build starts with.
  const [build, setBuild] = useState<TestBuild>(() => againstKiller(createTestBuild(), defaultKillerSlug(ruleset)));
  const scope = resolveExplorerScope(ruleset, explorer.scope);
  // Both pages are about the same killer.
  const killer = scope.kind === 'killer' ? scope.killer?.killerSlug : undefined;
  return (
    <div className="space-y-4">
      <Segmented
        label={t('studio.mode.player')}
        value={page}
        onChange={setPage}
        options={[
          { value: 'rules', label: t('studio.player.rules') },
          { value: 'build', label: t('studio.player.build') },
        ]}
      />
      {page === 'rules' ? (
        <RulesetExplorerView state={explorer} ruleset={ruleset} changelog={mergeChangelog(ruleset.changelog ?? [])} />
      ) : (
        <>
          <Notice>{t('preview.buildNote')}</Notice>
          <BuildTester
            ruleset={ruleset}
            value={killer ? againstKiller(build, killer) : build}
            onChange={setBuild}
            onKiller={(slug) => explorer.setScope(slug ? { kind: 'killer', slug } : { kind: 'general' })}
          />
        </>
      )}
    </div>
  );
}
