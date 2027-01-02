import React from 'react';
import { useI18n } from '../../i18n';
import type { GalleryPublisherType, PublicGallery } from '../../lib/types';
import { Badge } from '../ui';

const STATUS_TONES = { anonymous: 'neutral', unverified: 'warning', organization: 'good' } as const satisfies Record<GalleryPublisherType, string>;

export function PublisherStatus({ type }: { type: GalleryPublisherType }): React.JSX.Element {
  const { t } = useI18n();
  return <Badge tone={STATUS_TONES[type]}>{t(`gallery.publisherStatus.${type}`)}</Badge>;
}

/**
 * Who publishes, apart from who runs the rules. How far the name can be trusted is a badge of its own before
 * it, because a name can hold the same words. `bdi` keeps its writing direction to itself.
 */
export function GalleryPublisher({ gallery }: { gallery: PublicGallery['gallery'] }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 py-0.5 text-xs text-slate-300">
      <span className="text-slate-400">{t('gallery.publisher')}</span>{' '}
      <PublisherStatus type={gallery.publisherType} />{' '}
      {gallery.teamName !== null && <bdi className="wrap-anywhere min-w-0 font-semibold">{gallery.teamName}</bdi>}
    </p>
  );
}

/** The publisher's own words, if there are any, and what RBD knows about them. */
export function GalleryAbout({ gallery }: { gallery: PublicGallery['gallery'] }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <>
      {gallery.introduction && <p className="wrap-anywhere whitespace-pre-line text-sm text-slate-300">{gallery.introduction}</p>}
      <p>{t(`gallery.publisherNote.${gallery.publisherType}`)}</p>
    </>
  );
}
