import React, { useEffect, useId, useRef, useState } from 'react';
import { type AnyRuleset, exportRulesetText } from '@rbd/core';
import { Check, ChevronDown, Copy, Download, Lock } from 'lucide-react';
import { useI18n } from '../i18n';
import { downloadText } from '../lib/buildState';
import { useApp } from '../lib/context';
import type { ZipExport } from '../lib/rulesetExport';
import { copyToClipboard } from '../lib/shareLinks';
import { buttonClass } from './ui';

const TEXT_FORMATS = {
  markdown: { format: 'discord_markdown', extension: 'md', mimeType: 'text/markdown;charset=utf-8' },
  text: { format: 'plain_text', extension: 'txt', mimeType: 'text/plain;charset=utf-8' },
} as const;

export type TextFormat = keyof typeof TEXT_FORMATS;

const ACTION_CLASS = `${buttonClass()} shrink-0 pointer-coarse:min-h-11`;

/** A button that opens the ways to take the rules on display elsewhere. */
export function ExportMenu({
  ruleset,
  zip,
  className,
}: {
  ruleset: AnyRuleset | null;
  zip: ZipExport | null;
  /** Of the button. */
  className: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, showToast } = useApp();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<{ format: TextFormat } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const shown = open && ruleset !== null;

  useEffect(() => {
    if (!shown) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeToButton();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [shown]);

  // What was copied is no longer what a new ruleset or language would give.
  useEffect(() => setCopied(null), [ruleset, gameLocale]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);

  /** The focused control goes away with the panel, so focus returns to the button. */
  const closeToButton = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const textOf = (rules: AnyRuleset, format: TextFormat) =>
    exportRulesetText(rules, { format: TEXT_FORMATS[format].format, locale: gameLocale });

  const copy = async (format: TextFormat) => {
    if (!ruleset) return;
    if (await copyToClipboard(textOf(ruleset, format))) {
      setCopied({ format });
      showToast(t('common.copied'), 'success');
    } else {
      setCopied(null);
      showToast(t('explorer.export.copyFailed'), 'error');
    }
  };

  const download = (format: TextFormat) => {
    if (!ruleset) return;
    const { extension, mimeType } = TEXT_FORMATS[format];
    downloadText(textOf(ruleset, format), `${ruleset.slug}-rulebook.${extension}`, mimeType);
    closeToButton();
  };

  return (
    // On phones the panel is as wide as the nearest positioned ancestor, the row of buttons.
    <div ref={rootRef} className="sm:relative">
      <button
        ref={buttonRef}
        type="button"
        disabled={!ruleset}
        aria-expanded={shown}
        aria-controls={shown ? panelId : undefined}
        onClick={() => setOpen(!shown)}
        className={className}
      >
        <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{t('explorer.export.button')}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
      </button>
      {shown && (
        <ExportPanel
          id={panelId}
          zip={zip}
          copied={copied?.format ?? null}
          onCopy={(format) => void copy(format)}
          onDownload={download}
          onZipDownload={closeToButton}
        />
      )}
    </div>
  );
}

export function ExportPanel({
  id,
  zip,
  copied,
  onCopy,
  onDownload,
  onZipDownload,
}: {
  id: string;
  zip: ZipExport | null;
  copied: TextFormat | null;
  onCopy: (format: TextFormat) => void;
  onDownload: (format: TextFormat) => void;
  onZipDownload: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const zipName = t('explorer.export.zip');
  const zipLabel = t('explorer.export.downloadFormat', { format: zipName });
  return (
    <div
      id={id}
      role="group"
      aria-label={t('explorer.export.button')}
      // No `top`: it stays right below the button even where the row wraps. Above the sticky bar.
      className="absolute inset-x-0 z-[36] mt-1.5 rounded-xl border border-slate-700 bg-[#0f1420] shadow-2xl shadow-black/80 sm:right-auto sm:w-96"
    >
      <ul className="divide-y divide-slate-800/80">
        {(['markdown', 'text'] as const).map((format) => {
          const name = t(`explorer.export.${format}`);
          const CopyIcon = copied === format ? Check : Copy;
          return (
            <Row key={format} name={name}>
              <button
                type="button"
                aria-label={t('explorer.export.copyFormat', { format: name })}
                onClick={() => onCopy(format)}
                className={ACTION_CLASS}
              >
                <CopyIcon className={`h-3.5 w-3.5 ${copied === format ? 'text-emerald-400' : ''}`} aria-hidden="true" />
                <span>{t('common.copy')}</span>
              </button>
              <button
                type="button"
                aria-label={t('explorer.export.downloadFormat', { format: name })}
                onClick={() => onDownload(format)}
                className={ACTION_CLASS}
              >
                <DownloadLabel />
              </button>
            </Row>
          );
        })}
        {zip && (
          <Row name={zipName} hint={zip.status === 'disabled' ? t('explorer.export.downloadDisabled') : undefined}>
            {zip.status === 'available' ? (
              <a href={zip.href} download aria-label={zipLabel} onClick={onZipDownload} className={ACTION_CLASS}>
                <DownloadLabel />
              </a>
            ) : (
              <button type="button" disabled aria-label={zipLabel} className={ACTION_CLASS}>
                <DownloadLabel locked />
              </button>
            )}
          </Row>
        )}
      </ul>
    </div>
  );
}

function Row({ name, hint, children }: { name: string; hint?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5">
      <div className="min-w-28 flex-1 text-sm font-medium text-slate-200">
        {name}
        {hint && <p className="text-xs font-normal text-slate-400">{hint}</p>}
      </div>
      <div className="flex gap-2">{children}</div>
    </li>
  );
}

function DownloadLabel({ locked = false }: { locked?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const Icon = locked ? Lock : Download;
  return (
    <>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{t('explorer.export.download')}</span>
    </>
  );
}
