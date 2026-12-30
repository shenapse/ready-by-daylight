import React, { useEffect, useState } from 'react';
import { Check, Link2, Wrench } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';
import { copyToClipboard, type ShareDestination, type ShareTarget, shareUrl } from '../lib/shareLinks';
import { Dialog } from './Dialog';
import { Button, buttonClass, inputClass } from './ui';

const ICONS = { rules: Link2, craft: Wrench } as const;

/** Copies the link to published rules, or to the Build Crafter with them. */
export function ShareLinkButton({
  target,
  destination,
  scope,
  disabled = false,
  className = buttonClass(),
  iconClassName = 'h-3.5 w-3.5',
}: {
  target: ShareTarget;
  destination: ShareDestination;
  /** The killer or group that the rules page opens on. */
  scope?: string;
  disabled?: boolean;
  className?: string;
  iconClassName?: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const { showToast } = useApp();
  const [copied, setCopied] = useState(false);
  /** The link that the browser refused to copy. */
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    const url = shareUrl(window.location.origin, target, destination, scope);
    if (await copyToClipboard(url)) {
      setCopied(true);
      showToast(t(`share.copied.${destination}`), 'success');
    } else {
      setRefused(url);
    }
  };

  const Icon = copied ? Check : ICONS[destination];
  return (
    <>
      <button type="button" disabled={disabled} onClick={() => void copy()} className={className}>
        <Icon className={`${iconClassName} shrink-0 ${copied ? 'text-emerald-400' : ''}`} aria-hidden="true" />
        <span>{t(`share.copy.${destination}`)}</span>
      </button>
      {refused !== null && (
        <ShareLinkDialog url={refused} destination={destination} onClose={() => setRefused(null)} />
      )}
    </>
  );
}

/** Shows a link that could not be copied, selected and ready to copy by hand. */
export function ShareLinkDialog({
  url,
  destination,
  onClose,
}: {
  url: string;
  destination: ShareDestination;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Dialog
      title={t(`share.copy.${destination}`)}
      onClose={onClose}
      initialFocus="[data-share-url]"
      footer={<Button onClick={onClose}>{t('common.close')}</Button>}
    >
      <p>{t('share.copyFailed')}</p>
      <input
        readOnly
        data-share-url=""
        value={url}
        aria-label={t(`share.copy.${destination}`)}
        onFocus={(e) => e.target.select()}
        className={`font-mono ${inputClass}`}
      />
    </Dialog>
  );
}
