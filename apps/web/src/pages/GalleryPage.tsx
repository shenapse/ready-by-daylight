import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { LayoutGrid } from 'lucide-react';
import { GalleryView } from '../components/gallery/GalleryView';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { ReportModal } from '../components/ReportModal';
import { Button, Loading, Notice, Panel } from '../components/ui';
import { useI18n } from '../i18n';
import { ApiClientError, getGalleryWatchlistId, getPublicGallery } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import type { EmbedSearch } from '../lib/embed';
import { type GalleryEmbedSearch, galleryLocks, type GallerySearch, hasLocks, withLocks } from '../lib/gallery';
import type { PublicGallery } from '../lib/types';

type Loaded = { state: 'loading' } | { state: 'gone' } | { state: 'failed'; message: string } | { state: 'ready'; data: PublicGallery };

/** The same words whatever the reason, as from the server: the publisher's affairs are not the visitor's. */
export function GalleryUnavailable(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Panel title={t('gallery.title')} icon={LayoutGrid}>
      <Notice title={t('gallery.unavailable')}>
        <p>{t('gallery.unavailableNote')}</p>
      </Notice>
    </Panel>
  );
}

/** A published gallery, for anyone with its address. It never asks for a login. */
export function GalleryPage({ embed = false }: { embed?: boolean }): React.JSX.Element {
  const { t, setLocale } = useI18n();
  const { auth, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const { galleryId = '' } = useParams({ strict: false });
  // The language belongs to the embed, not to the view that a visitor shares.
  const { lang, fixed, ...addressed }: GalleryEmbedSearch & EmbedSearch = useSearch({ strict: false });
  const { kind, killer } = addressed;
  const locks = useMemo(() => (embed ? galleryLocks({ fixed, kind, killer }) : {}), [embed, fixed, kind, killer]);
  const isFixed = hasLocks(locks);
  // In a fixed embed the address says what is locked. A visitor's own choice there would become a lock too.
  const [chosen, setChosen] = useState<GallerySearch>(addressed);
  const view = isFixed ? withLocks(chosen, locks) : addressed;
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [isReporting, setIsReporting] = useState(false);
  const [watchlistId, setWatchlistId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoaded({ state: 'loading' });
    getPublicGallery(galleryId).then(
      (data) => !cancelled && setLoaded({ state: 'ready', data }),
      (error: unknown) => {
        if (cancelled) return;
        setLoaded(
          error instanceof ApiClientError && error.status === 404
            ? { state: 'gone' }
            : { state: 'failed', message: errorMessage(error, t('gallery.loadFailed')) },
        );
      },
    );
    return () => {
      cancelled = true;
    };
    // Another language must not load it again.
  }, [galleryId, attempt]);

  // Asked apart from the public answer, which is the same for everybody and knows no session.
  const userId = embed ? null : (auth.user?.id ?? null);
  useEffect(() => {
    setWatchlistId(null);
    if (userId === null) return;
    let cancelled = false;
    getGalleryWatchlistId(galleryId).then(
      (id) => !cancelled && setWatchlistId(id),
      // The gallery itself does not depend on it.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [galleryId, userId]);

  const setView = useCallback(
    (next: GallerySearch) => {
      if (isFixed) setChosen(next);
      else void navigate({ to: '.', search: () => ({ ...next, ...(lang && { lang }) }), replace: true, resetScroll: false });
    },
    [navigate, lang, isFixed],
  );

  const languageSwitch = embed && (
    <LanguageSwitch
      onChange={(next) => {
        setLocale(next);
        // Kept in the address of the frame only, for when it is loaded again.
        void navigate({ to: '.', search: (search: Record<string, unknown>) => ({ ...search, lang: next }), replace: true, resetScroll: false });
      }}
    />
  );
  // A fixed embed has it in its header.
  const aboveContents = embed && !(isFixed && loaded.state === 'ready') && <div className="mb-3 flex justify-end">{languageSwitch}</div>;

  const contents = () => {
    switch (loaded.state) {
      case 'loading':
        return <Loading label={t('common.loading')} />;
      case 'gone':
        return <GalleryUnavailable />;
      case 'failed':
        return (
          <Notice tone="error">
            <p>{loaded.message}</p>
            <Button onClick={() => setAttempt((count) => count + 1)}>{t('gallery.retry')}</Button>
          </Notice>
        );
      case 'ready':
        return (
          <>
            <GalleryView
              data={loaded.data}
              view={view}
              onView={setView}
              locks={locks}
              surface={embed ? 'embed' : 'page'}
              languageSwitch={languageSwitch}
              watchlistId={watchlistId}
              onReport={embed ? undefined : () => setIsReporting(true)}
            />
            {isReporting && (
              <ReportModal
                targetType="build_gallery"
                targetId={galleryId}
                targetLabel={loaded.data.gallery.teamName ?? t('gallery.title')}
                onClose={() => setIsReporting(false)}
                onSubmitted={() => showToast(t('report.submitted'), 'success')}
              />
            )}
          </>
        );
    }
  };
  return (
    <>
      {aboveContents}
      {contents()}
    </>
  );
}
