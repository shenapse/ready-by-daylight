import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n';
import { getOrgDetails, updateRulesetSettings } from '../lib/api';
import { useApp } from '../lib/context';
import { unmetForSharing } from '../lib/projects';
import { applySettingsPatch, onlyWithdraws, rebaseSettingsPatch, settingsPatch, type SettingsPatch, summarizeSettings } from '../lib/rulesetSettings';
import type { Eligibility, ProjectDetail, RulesetSummaryItem } from '../lib/types';
import { useAction } from '../lib/useAction';
import { useUnsavedInput } from '../lib/useUnsavedInput';
import { EligibilityReasons, ReconfirmButton } from './DiscordEligibilityPanel';
import { DocsLink } from './DocsLink';
import { PublicationSettings, RulesetModerationNotice } from './PublicationSettings';
import { Button, Loading, Notice, Panel } from './ui';

export interface LiveSettings {
  /** The published ruleset of the project as last read or saved, `null` until it is known. */
  ruleset: RulesetSummaryItem | null;
  /** The newest attempt to read it failed, so `ruleset` may be out of date. */
  failed: boolean;
  reload: () => Promise<void>;
  onSaved: (ruleset: RulesetSummaryItem) => void;
}

/** The organization whose published ruleset has the settings of this project, if there is one that the person belongs to. */
const publishedOrg = (project: ProjectDetail | null): string | null =>
  project?.owner.kind === 'org' && !project.isGuest && project.published ? project.owner.orgSlug : null;

/** The live settings of the ruleset an organization's project publishes, shared by the summary and the form. */
export function useLiveSettings(project: ProjectDetail | null): LiveSettings {
  const orgSlug = publishedOrg(project);
  const slug = project?.slug;
  const [state, setState] = useState<Pick<LiveSettings, 'ruleset' | 'failed'>>({ ruleset: null, failed: false });

  // Only the newest answer counts: one asked for before saving must not bring the old settings back.
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    if (!orgSlug) return;
    const own = ++sequence.current;
    const found = await getOrgDetails(orgSlug).then(
      ({ rulesets }) => rulesets.find((ruleset) => ruleset.slug === slug) ?? null,
      () => null,
    );
    if (own !== sequence.current) return;
    setState((previous) => (found ? { ruleset: found, failed: false } : { ...previous, failed: true }));
  }, [orgSlug, slug]);

  // Runs again with every reload of the project: the settings may have changed in another tab.
  useEffect(() => void reload(), [reload, project]);

  const onSaved = useCallback((saved: RulesetSummaryItem) => {
    sequence.current += 1;
    setState(({ ruleset }) => ({ ruleset: { ...ruleset, ...saved }, failed: false }));
  }, []);

  return { ...state, reload, onSaved };
}

/** What the live settings are now, for the head of the project's page. They are changed in its settings. */
export function ProjectVisibilitySummary({
  project,
  live: { ruleset, failed },
}: {
  project: ProjectDetail;
  live: Pick<LiveSettings, 'ruleset' | 'failed'>;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (!publishedOrg(project)) return null;
  return (
    <p className="border-t border-slate-800 pt-3 text-xs text-slate-300">
      <span className="font-semibold">{t('workspace.visibility.heading')}</span>{' '}
      {/* Settings that could not be read again may be wrong by now. */}
      {failed ? t('workspace.visibility.unknown') : ruleset ? summarizeSettings(ruleset, t).join(' · ') : t('common.loading')}
    </p>
  );
}

/** Listing, visibility and export in the project's settings. */
export function ProjectVisibilityPanel({ project, live }: { project: ProjectDetail; live: LiveSettings }): React.JSX.Element | null {
  const { t } = useI18n();
  const { auth } = useApp();
  if (project.owner.kind !== 'org') return null;
  const { orgSlug, suspended } = project.owner;
  const { ruleset, failed } = live;
  return (
    <Panel
      title={t('organizer.visibility.heading')}
      icon={Eye}
      description={t(project.published ? 'workspace.visibility.note' : 'workspace.visibility.afterPublish')}
      actions={<DocsLink page="guides/visibility/" label={t('docs.visibilityLink')} />}
    >
      {project.published && failed && (
        <Notice tone="error">
          <p>{t('workspace.visibility.loadFailed')}</p>
          <Button icon={RefreshCw} onClick={() => void live.reload()}>
            {t('common.refresh')}
          </Button>
        </Notice>
      )}
      {project.published && !ruleset && !failed && <Loading label={t('common.loading')} />}
      {project.published && ruleset && (
        <LiveSettingsForm
          key={ruleset.id}
          orgSlug={orgSlug}
          ruleset={ruleset}
          stale={failed}
          suspended={suspended}
          unmet={unmetForSharing(project, auth)}
          onReload={live.reload}
          onSaved={live.onSaved}
        />
      )}
    </Panel>
  );
}

function LiveSettingsForm({
  orgSlug,
  ruleset,
  stale,
  suspended,
  unmet,
  onReload,
  onSaved,
}: {
  orgSlug: string;
  ruleset: RulesetSummaryItem;
  /** The settings on display may be out of date. */
  stale: boolean;
  suspended: boolean;
  /** What the person lacks for making more public. Withdrawing works without it. */
  unmet: Eligibility | null;
  onReload: () => Promise<void>;
  onSaved: (ruleset: RulesetSummaryItem) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { refreshPublicRulesets } = useApp();
  const { busy, run } = useAction();
  // Only the changes are kept, so that they survive a reload without hiding what somebody else saved.
  const [edit, setEdit] = useState<SettingsPatch>({});
  const patch = rebaseSettingsPatch(ruleset, edit);
  const shown = applySettingsPatch(ruleset, patch);
  // Newer live settings: forget the parts of the edit that no longer change anything.
  const [base, setBase] = useState(ruleset);
  if (base !== ruleset) {
    setBase(ruleset);
    setEdit(patch);
  }
  const isChanged = Object.keys(patch).length > 0;
  const isBlocked = unmet !== null && !onlyWithdraws(patch);
  useUnsavedInput({ label: isChanged ? t('organizer.visibility.heading') : null, parts: ['tab'] });

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          'save',
          async () => {
            const { ruleset: saved } = await updateRulesetSettings(orgSlug, ruleset.slug, patch);
            onSaved(saved);
            setEdit({});
            void refreshPublicRulesets();
          },
          // The refusal may come from a change made elsewhere: show what is live now.
          { success: t('organizer.visibility.saved'), onError: () => void onReload() },
        );
      }}
    >
      <RulesetModerationNotice ruleset={ruleset} />
      {unmet && !suspended && (
        <Notice tone="warning" title={t('workspace.visibility.withdrawOnly')}>
          <EligibilityReasons eligibility={unmet} />
          <ReconfirmButton />
        </Notice>
      )}
      <fieldset disabled={busy !== null || suspended} className="min-w-0 disabled:opacity-60">
        <PublicationSettings
          value={shown.visibility}
          onChange={(visibility) => setEdit(settingsPatch(ruleset, { ...shown, visibility }))}
          listed={shown.isListed}
          onListedChange={(isListed) => setEdit(settingsPatch(ruleset, { ...shown, isListed }))}
        />
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" tone="primary" busy={busy !== null} disabled={!isChanged || isBlocked || stale || suspended}>
          {t('organizer.visibility.save')}
        </Button>
        {isChanged && (
          <>
            <Button disabled={busy !== null} onClick={() => setEdit({})}>
              {t('common.unsaved.discard')}
            </Button>
            <span role="status" className="text-xs text-amber-200">
              {t('workspace.visibility.unsaved')}
            </span>
          </>
        )}
      </div>
    </form>
  );
}
