import React, { useMemo, useState } from 'react';
import { Shield } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useApp } from '../../lib/context';
import { type GallerySearch, type GalleryVersion, matchupName, NO_KILLER } from '../../lib/gallery';
import type { GalleryChanges, GalleryContent, GalleryPreview, GallerySheetRef, PublicGallerySheet, WatchGallery } from '../../lib/types';
import { rulesOfVersion, useWatchRules, type WatchRules } from '../../lib/useWatchRules';
import { diffBuilds } from '../../lib/watch';
import { Dialog } from '../Dialog';
import { EntityIcon } from '../EntityIcon';
import { GallerySheetCard } from '../gallery/GallerySheetCard';
import { GalleryView } from '../gallery/GalleryView';
import { SheetGrid } from '../SheetGrid';
import { Button, Notice } from '../ui';
import { BuildDiffList, DiffRow } from './WatchBuildDiff';

export interface Review extends GalleryPreview {
  /** The gallery that the preview was made for. Another one needs another review. */
  version: GalleryVersion;
  /** What was reviewed is what gets published, even if a build changes while the dialog is open. */
  content: GalleryContent;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;
type SettingChange = GalleryChanges['settings'][number];

const SETTING_LABELS: Record<SettingChange['field'], string> = {
  teamName: 'watch.gallery.withheld.teamName',
  introduction: 'watch.gallery.introduction',
  websiteUrl: 'watch.gallery.website',
  discordUrl: 'watch.gallery.discord',
  showPlayerNames: 'watch.gallery.review.playerNames',
  showDates: 'watch.gallery.review.dates',
  violationDisplay: 'watch.gallery.review.violations',
};

function settingValue(t: Translate, field: SettingChange['field'], value: string | boolean | null): string {
  if (typeof value === 'boolean') return t(`watch.gallery.review.${value ? 'on' : 'off'}`);
  if (value === null) return t('common.none');
  return field === 'violationDisplay' ? t(`watch.gallery.violations.${value}`) : value;
}

export function WithheldFields({ fields }: { fields: WatchGallery['withheld'] }): React.JSX.Element {
  const { t } = useI18n();
  return <p>{fields.map((field) => t(`watch.gallery.withheld.${field}`)).join(t('common.listSeparator'))}</p>;
}

/** Everything that changes, in one line. */
export function changeSummary(t: Translate, { added, updated, removed, settings }: GalleryChanges): string {
  const counts = { added, updated, removed };
  return [
    ...(['added', 'updated', 'removed'] as const).flatMap((kind) =>
      counts[kind].length > 0 ? [t(`watch.gallery.review.count.${kind}`, { count: counts[kind].length })] : [],
    ),
    ...settings.map(({ field, after }) =>
      typeof after === 'boolean'
        ? t('watch.gallery.review.switched', { setting: t(SETTING_LABELS[field]), value: settingValue(t, field, after) })
        : t('watch.gallery.review.changed', { setting: t(SETTING_LABELS[field]) }),
    ),
  ].join(' · ');
}

/** The last step before anything is published: all of a gallery that opens, or what an update changes. */
export function PreviewDialog({
  review: { preview, hiddenSheets, changes },
  rulesetName,
  resumesAutoPublish = false,
  endedSheets = 0,
  withheld,
  representativeNotice,
  busy,
  onClose,
  onPublish,
}: {
  review: Review;
  rulesetName: string;
  /** The gallery was withdrawn while it published by itself, which it does again from now on. */
  resumesAutoPublish?: boolean;
  /** Publishing clears the notice about them, also without a change. */
  endedSheets?: number;
  /** What this publication deletes from what is stored. */
  withheld: WatchGallery['withheld'];
  /** What keeps the organization from publishing. The preview itself does not depend on it. */
  representativeNotice: React.ReactNode;
  busy: boolean;
  onClose: () => void;
  onPublish: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [view, setView] = useState<GallerySearch>({});
  const isUpdate = changes.mode === 'update';
  const hasChanges = changes.added.length + changes.updated.length + changes.removed.length + changes.settings.length > 0;
  const canPublish = !isUpdate || hasChanges || withheld.length > 0 || endedSheets > 0;
  const whole = <GalleryView data={preview} view={view} onView={setView} surface="preview" />;
  return (
    <Dialog
      title={t(isUpdate ? 'watch.gallery.review.title' : 'watch.gallery.previewTitle')}
      onClose={onClose}
      wide
      keepOpen
      footer={
        <>
          <Button onClick={onClose}>{t('watch.gallery.back')}</Button>
          <Button tone="primary" busy={busy} disabled={Boolean(representativeNotice) || !canPublish} onClick={onPublish}>
            {t(isUpdate ? 'watch.gallery.update' : 'watch.gallery.publish')}
          </Button>
        </>
      }
    >
      {isUpdate && (
        <p className="text-sm font-semibold text-slate-100">{hasChanges ? changeSummary(t, changes) : t('watch.gallery.review.nothing')}</p>
      )}
      {representativeNotice}
      {changes.newlyUnlisted && (
        <Notice tone="warning" title={t('watch.gallery.unlisted')}>
          <p>{t('watch.gallery.unlistedNote', { name: rulesetName, path: preview.ruleset.path })}</p>
        </Notice>
      )}
      {withheld.length > 0 && (
        <Notice tone="warning" title={t('watch.gallery.withheldDelete')}>
          <WithheldFields fields={withheld} />
          <p>{t('watch.gallery.withheldDeleteNote')}</p>
        </Notice>
      )}
      {!isUpdate && (
        <Notice>
          <ul className="list-disc space-y-1 pl-4">
            <li>{t('watch.gallery.linkNote')}</li>
            <li>{t('watch.gallery.pngNote')}</li>
          </ul>
        </Notice>
      )}
      {resumesAutoPublish && <Notice tone="warning">{t('watch.auto.resumes')}</Notice>}
      {hiddenSheets > 0 && <p className="text-xs text-amber-200">{t('watch.gallery.hiddenSheets', { count: hiddenSheets })}</p>}
      {isUpdate ? <ChangeList preview={preview} changes={changes} whole={whole} /> : whole}
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-bold text-slate-100">{title}</h3>
      {children}
    </section>
  );
}

/** A sheet without its build: one that leaves, or that visitors cannot see now. */
function SheetLine({ sheet: { title, kind, killer } }: { sheet: GallerySheetRef }): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  return (
    <p className="flex items-center gap-2 text-xs text-slate-300">
      {killer ? (
        <EntityIcon category="killer" slug={killer} role="killer" alt="" className="h-7 w-7 shrink-0 rounded-md" />
      ) : (
        <Shield className="h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
      )}
      <span className="wrap-anywhere min-w-0">
        {matchupName(t, { kind, killer: killer ?? NO_KILLER }, gameLocale)}
        {title && <span className="font-semibold text-slate-100"> · {title}</span>}
      </span>
    </p>
  );
}

/** What visitors will find changed since the current public gallery. The rest opens on demand. */
function ChangeList({
  preview,
  changes: { added, updated, removed, settings, unchangedCount },
  whole,
}: {
  preview: GalleryPreview['preview'];
  changes: GalleryChanges;
  whole: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const [isWhole, setIsWhole] = useState(false);
  const { ruleset, sheets } = preview;
  const loadedRules = useWatchRules(sheets.some(({ status }) => status === 'invalid') ? ruleset.path : null, ruleset.versionLabel);
  const rules = rulesOfVersion(loadedRules, ruleset.versionLabel);
  const shown = useMemo(() => new Map(sheets.map((sheet) => [sheet.id, sheet])), [sheets]);
  return (
    <>
      {settings.length > 0 && (
        <Section title={t('watch.gallery.review.settings')}>
          <ul className="space-y-1.5 text-xs">
            {settings.map(({ field, before, after, playerNames }) => (
              <React.Fragment key={field}>
                <DiffRow label={t(SETTING_LABELS[field])} before={settingValue(t, field, before)} after={settingValue(t, field, after)} />
                {playerNames && playerNames.length > 0 && (
                  <li className="wrap-anywhere text-amber-200">
                    {t('watch.gallery.review.newNames', { names: playerNames.join(t('common.listSeparator')) })}
                  </li>
                )}
              </React.Fragment>
            ))}
          </ul>
        </Section>
      )}
      {added.length > 0 && (
        <Section title={t('watch.gallery.review.added', { count: added.length })}>
          <SheetGrid kind="alone">
            {added.map((sheet) => (
              <ReviewedSheet key={sheet.id} sheet={sheet} shown={shown.get(sheet.id)} rules={rules} />
            ))}
          </SheetGrid>
        </Section>
      )}
      {updated.length > 0 && (
        <Section title={t('watch.gallery.review.updated', { count: updated.length })}>
          <SheetGrid kind="alone">
            {updated.map(({ before, after, ...sheet }) => (
              <div key={sheet.id} className="min-w-0 space-y-2">
                <ReviewedSheet sheet={sheet} shown={shown.get(sheet.id)} rules={rules} />
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/15 p-2.5">
                  <BuildDiffList
                    diff={diffBuilds(before.build, after.build, gameLocale)}
                    title={before.title === after.title ? null : { before: before.title, after: after.title }}
                    description={
                      before.description === after.description
                        ? null
                        : { before: before.description ?? '', after: after.description ?? '' }
                    }
                  />
                </div>
              </div>
            ))}
          </SheetGrid>
        </Section>
      )}
      {removed.length > 0 && (
        <Section title={t('watch.gallery.review.removed', { count: removed.length })}>
          <ul className="space-y-1">
            {removed.map((sheet) => (
              <li key={sheet.id}>
                <SheetLine sheet={sheet} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      {unchangedCount > 0 && <p className="text-xs text-slate-400">{t('watch.gallery.review.unchanged', { count: unchangedCount })}</p>}
      {/* Mounted once it is opened: it can hold hundreds of builds. */}
      <details onToggle={(e) => e.currentTarget.open && setIsWhole(true)}>
        <summary className="w-fit cursor-pointer py-1 text-xs font-semibold text-sky-300">{t('watch.gallery.review.whole')}</summary>
        {isWhole && <div className="pt-2">{whole}</div>}
      </details>
    </>
  );
}

function ReviewedSheet({
  sheet,
  shown,
  rules,
}: {
  sheet: GallerySheetRef;
  /** Missing while the gallery hides the sheet because of violations. */
  shown: PublicGallerySheet | undefined;
  rules: WatchRules | null;
}): React.JSX.Element {
  return shown ? (
    <GallerySheetCard sheet={shown} rules={rules} view="icons" crafterHref={null} onDownload={null} heading="h4" />
  ) : (
    <SheetLine sheet={sheet} />
  );
}
