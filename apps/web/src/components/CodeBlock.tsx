import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';
import { Notice } from './ui';

export interface CopyText {
  text: string;
  /** Of the element that shows the text. */
  ref: React.RefObject<HTMLPreElement | null>;
  copy: () => void;
  /** For two seconds. */
  copied: boolean;
  failed: boolean;
}

/** Copies a text that is in view. Where the browser refuses, it is selected, so that the person can copy it. */
export function useCopyText(text: string): CopyText {
  const { t } = useI18n();
  const { showToast } = useApp();
  const ref = useRef<HTMLPreElement>(null);
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => setResult(null), [text]);
  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult(null), 2_000);
    return () => clearTimeout(timer);
  }, [result]);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
      showToast(t('common.copied'), 'success');
    } catch {
      setResult('failed');
      if (!ref.current) return;
      ref.current.focus();
      window.getSelection()?.selectAllChildren(ref.current);
    }
  }, [text, t, showToast]);
  return { text, ref, copy: () => void copy(), copied: result === 'copied', failed: result === 'failed' };
}

const PRE = 'p-3 font-mono text-xs leading-relaxed text-slate-200';

/** The text of `useCopyText`. If `wrap`, long lines break, and a long text scrolls inside. */
export function CopyableText({ copy, label, wrap = false }: { copy: CopyText; label: string; wrap?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <>
      <pre
        ref={copy.ref}
        tabIndex={0}
        role="group"
        aria-label={label}
        className={`${PRE} ${wrap ? 'max-h-40 overflow-y-auto whitespace-pre-wrap break-all' : 'overflow-x-auto whitespace-pre'}`}
      >
        {copy.text}
      </pre>
      {copy.failed && (
        <div className="p-2 pt-0">
          <Notice tone="warning">{t('common.copyFailed')}</Notice>
        </div>
      )}
    </>
  );
}

/** Text to copy elsewhere, such as a command or a secret. */
export function CodeBlock({ title, code, wrap }: { title: string; code: string; wrap?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const copy = useCopyText(code);
  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b0f19]">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-1.5">
        <span className="text-xs font-semibold text-slate-400">{title}</span>
        <button
          type="button"
          onClick={copy.copy}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800"
        >
          <Copy className="h-3 w-3" aria-hidden="true" />
          {t('organizer.mcp.copy')}
        </button>
      </div>
      <CopyableText copy={copy} label={title} wrap={wrap} />
    </div>
  );
}
