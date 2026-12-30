import { publicEventExportUrl, publicExportUrl } from './api';

/** A published ruleset or event, whose YAML files the server can hand out. */
export type ZipSource =
  | { kind: 'public'; orgSlug: string; rulesetSlug: string; versionTag: string }
  | { kind: 'event'; eventId: string };

export type ZipExport = { status: 'available'; href: string } | { status: 'disabled' };

/**
 * How the YAML files are offered. Null where there are none to download: the studio, local or demo, only
 * reviews, and `rbd export` creates the bundle.
 */
export function zipExportOf(source: ZipSource | null, allowDataDownload: boolean, locale: string): ZipExport | null {
  if (!source) return null;
  if (!allowDataDownload) return { status: 'disabled' };
  return {
    status: 'available',
    href:
      source.kind === 'event'
        ? publicEventExportUrl(source.eventId, 'zip', locale)
        : publicExportUrl(source.orgSlug, source.rulesetSlug, source.versionTag, 'zip', locale),
  };
}
