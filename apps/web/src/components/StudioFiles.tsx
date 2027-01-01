import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ValidationDiagnostic } from '@rbd/core';
import { Check, Copy, FileCode2, ListChecks } from 'lucide-react';
import { useI18n } from '../i18n';
import { Diagnostics } from './Diagnostics';
import { Button, inputClass, Notice, Panel } from './ui';

export interface StudioFilesProps {
  files: readonly string[];
  contents: Readonly<Record<string, string>>;
  /** Of the newest files. */
  diagnostics: readonly ValidationDiagnostic[];
  gameLocale: string;
  /** The file in the address, which may be gone by now, and the line to point out. */
  file: string | undefined;
  line: number | undefined;
  onOpen: (file: string, line?: number) => void;
  /** Leads to the findings of all files. */
  onAll: () => void;
}

/** The files of the folder as they are on disk, each with its own findings. Nothing can be edited here. */
export function StudioFiles({ files, contents, diagnostics, gameLocale, file, line, onOpen, onAll }: StudioFilesProps): React.JSX.Element {
  const { t } = useI18n();
  const shown = file !== undefined && files.includes(file) ? file : files.includes('manifest.yaml') ? 'manifest.yaml' : files[0];
  const content = shown === undefined ? '' : (contents[shown] ?? '');
  const lines = useMemo(() => content.replace(/\n$/, '').split('\n'), [content]);
  // The line is where a link led, as the file was then. Once something else stands there, it means nothing.
  const [visit, setVisit] = useState(0);
  const target = `${visit}|${file}|${line}`;
  const arrival = useRef<{ target: string; text: string | undefined } | null>(null);
  const textThere = line === undefined || shown !== file ? undefined : lines[line - 1];
  if (arrival.current?.target !== target) arrival.current = { target, text: textThere };
  const marked = textThere !== undefined && arrival.current.text === textThere ? line : undefined;
  const open = (path: string, at?: number) => {
    setVisit((count) => count + 1);
    onOpen(path, at);
  };
  const findings = diagnostics.filter((diagnostic) => diagnostic.file === shown);
  const counts = useMemo(() => {
    const found = new Map<string, number>();
    for (const diagnostic of diagnostics) found.set(diagnostic.file, (found.get(diagnostic.file) ?? 0) + 1);
    return found;
  }, [diagnostics]);

  const code = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = code.current;
    const row = marked === undefined ? null : box?.querySelector<HTMLElement>(`[data-line="${marked}"]`);
    if (!box || !row) return;
    // Within the box, so that the name of the file stays in view above it.
    box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - (box.clientHeight - row.clientHeight) / 2;
    box.scrollIntoView({ block: 'start' });
    // The link that led here may be gone: the keyboard goes on from the file.
    box.focus({ preventScroll: true });
    // Only on arrival: later saves leave the page where the person has it.
  }, [target]);

  const position = marked === undefined ? shown : `${shown}:${marked}`;
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(position ?? '');
      setCopied(position ?? null);
    } catch {
      // The position is on display and can be selected.
    }
  };
  return (
    <Panel
      title={t('sandbox.review.inspectorHeading')}
      icon={FileCode2}
      actions={
        diagnostics.length > 0 && (
          <Button icon={ListChecks} onClick={onAll}>
            {t('sandbox.files.all', { count: diagnostics.length })}
          </Button>
        )
      }
    >
      {file !== undefined && shown !== file && <Notice tone="warning">{t('sandbox.files.gone', { file })}</Notice>}
      <Diagnostics items={findings} locale={gameLocale} onOpen={open} />
      <div className="sticky top-[5.75rem] z-10 sm:top-[3.75rem] flex flex-wrap items-center gap-2 bg-[#111623] py-1.5">
        <select
          aria-label={t('sandbox.files.choose')}
          value={shown ?? ''}
          onChange={(e) => open(e.target.value)}
          className={`${inputClass} max-w-sm font-mono`}
        >
          {files.map((path) => (
            <option key={path} value={path}>
              {counts.has(path) ? t('sandbox.files.withFindings', { file: path, count: counts.get(path)! }) : path}
            </option>
          ))}
        </select>
        {position !== undefined && (
          <Button icon={copied === position ? Check : Copy} onClick={() => void copy()}>
            {t(copied === position ? 'common.copied' : 'sandbox.files.copy', { position })}
          </Button>
        )}
      </div>
      <div
        ref={code}
        role="region"
        aria-label={shown}
        tabIndex={0}
        className="max-h-[70vh] scroll-mt-48 overflow-auto rounded-xl border border-slate-800 bg-[#070a10] py-2 font-mono text-xs leading-relaxed text-slate-200 sm:scroll-mt-28"
      >
        <div className="w-max min-w-full">
          {lines.map((text, index) => {
            const current = index + 1 === marked;
            return (
              <div key={index} data-line={index + 1} aria-current={current ? 'true' : undefined} className={`flex whitespace-pre pr-3.5 ${current ? 'bg-amber-500/20 text-white' : ''}`}>
                <span aria-hidden="true" className="mr-3 w-10 shrink-0 select-none text-right text-slate-500">
                  {index + 1}
                </span>
                <span>{text || ' '}</span>
              </div>
            );
          })}
        </div>
      </div>
    </Panel>
  );
}
