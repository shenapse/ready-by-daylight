import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { DEMO_MAX_FILE_BYTES, utf8ByteLength } from '../lib/demoSandbox';

export interface EditorJump {
  line: number;
  /** Changes on every request, so jumping to the same line twice still moves the caret. */
  nonce: number;
}

/**
 * Plain-text YAML editor for the demo sandbox. Typing only records a draft: nothing is validated
 * until the page applies the drafts (button or keyboard shortcut), the way the local sandbox
 * recompiles when a file is saved. Mount it with `key={path}`.
 */
export function DemoFileEditor({
  path,
  appliedContent,
  initialDraft,
  hasDraft,
  onDraft,
  jump,
}: {
  path: string;
  appliedContent: string;
  /** The unapplied edit kept from an earlier visit to this file, if any. */
  initialDraft?: string;
  hasDraft: boolean;
  onDraft: (path: string, content: string) => void;
  jump?: EditorJump | null;
}): React.JSX.Element {
  const { t } = useI18n();
  const [value, setValue] = useState(initialDraft ?? appliedContent);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Without a draft the editor shows the applied file: after an apply, or a reset to the sample.
  useEffect(() => {
    if (!hasDraft) setValue(appliedContent);
  }, [appliedContent, hasDraft]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!jump || !textarea) return;
    const lines = textarea.value.split('\n');
    const index = Math.min(Math.max(jump.line, 1), lines.length) - 1;
    const start = lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
    textarea.focus();
    textarea.setSelectionRange(start, start + (lines[index]?.length ?? 0));
    const lineHeight = Number.parseFloat(window.getComputedStyle(textarea).lineHeight) || 20;
    textarea.scrollTop = Math.max(0, (index - 3) * lineHeight);
  }, [jump]);

  const byteCount = utf8ByteLength(value);
  const nearLimit = byteCount >= DEMO_MAX_FILE_BYTES * 0.9;
  const overLimit = byteCount > DEMO_MAX_FILE_BYTES;

  return (
    <div>
      <textarea
        ref={textareaRef}
        value={value}
        maxLength={DEMO_MAX_FILE_BYTES}
        onChange={(e) => {
          setValue(e.target.value);
          onDraft(path, e.target.value);
        }}
        aria-label={t('sandbox.demo.editorLabel', { file: path })}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        wrap="off"
        className={`block h-[60vh] w-full resize-y rounded-xl border bg-[#070a10] p-3.5 font-mono text-xs leading-relaxed text-slate-200 focus:outline-none ${
          hasDraft ? 'border-amber-500/50 focus:border-amber-400/80' : 'border-slate-800 focus:border-sky-500/70'
        }`}
      />
      {nearLimit && (
        <p className={`mt-1 text-right font-mono text-[11px] ${overLimit ? 'text-rose-300' : 'text-amber-300'}`}>
          {t('sandbox.demo.fileSize', {
            current: Math.ceil(byteCount / 1024),
            limit: Math.floor(DEMO_MAX_FILE_BYTES / 1024),
          })}
        </p>
      )}
    </div>
  );
}
