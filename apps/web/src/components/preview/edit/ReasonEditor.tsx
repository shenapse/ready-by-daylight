import React, { useState } from 'react';
import { GENERAL_PATH, groupPath, killerPath, mutateReason, POOL_PATH, type ReasonedEntry, reasonKey, type ReasonScope, TEXT_LIMITS } from '@rbd/core';
import { MessageSquarePlus, Pencil } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { inputClass } from '../../ui';
import { usePreview } from '../context';
import { useScopeLabel } from './fields';
import { TextDialog } from './TextDialog';

function fileOf(scope: ReasonScope): string {
  switch (scope.kind) {
    case 'general':
      return GENERAL_PATH;
    case 'pool':
      return POOL_PATH;
    case 'group':
      return groupPath(scope.groupSlug);
    case 'killer':
      return killerPath(scope.killerSlug);
  }
}

/** Why something is banned, allowed or in the pool, and the button that says so. `name` is what the entry names. */
export function ReasonEditor({ scope, entry, name, compact = false }: { scope: ReasonScope; entry: ReasonedEntry; name: string; compact?: boolean }): React.JSX.Element | null {
  const { t } = useI18n();
  const { editing } = usePreview();
  const scopeLabel = useScopeLabel();
  const [open, setOpen] = useState(false);
  if (!editing) return null;
  const reason = editing.reasons.get(reasonKey(scope, entry));
  // A killer's own ban is in the file of the same name.
  const where = entry.kind === 'killer' ? name : t('studio.edit.reason.where', { name, scope: scopeLabel(scope) });
  const write = (next: string | null) =>
    editing.apply(t(next === null ? 'studio.edit.did.reasonRemove' : 'studio.edit.did.reason', { name: where }), (files) =>
      mutateReason(files, { scope, entry, reason: next }, editing.catalog),
    );
  const label = t(reason === undefined ? 'studio.edit.reason.add' : 'studio.edit.reason.change');
  const Icon = reason === undefined ? MessageSquarePlus : Pencil;
  return (
    <span className="inline-flex max-w-full items-center gap-1 text-xs">
      {reason !== undefined && (
        <span className="wrap-anywhere text-slate-300">
          <span className="text-slate-400">{t('studio.edit.reason')}:</span> {reason}
        </span>
      )}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`${label}: ${name}`}
        title={label}
        onClick={() => setOpen(true)}
        className="inline-flex shrink-0 items-center gap-1 rounded-md p-1 font-semibold text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        {!compact && reason === undefined && `${label}…`}
      </button>
      {open && <ReasonDialog name={name} file={fileOf(scope)} current={reason} onApply={write} onClose={() => setOpen(false)} />}
    </span>
  );
}

export function ReasonDialog({
  name,
  file,
  current = '',
  onApply,
  onClose,
}: {
  name: string;
  file: string;
  current?: string;
  onApply: (reason: string | null) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [reason, setReason] = useState(current);
  const title = t('studio.edit.reason.title', { name });
  return (
    <TextDialog
      title={title}
      pendingLabel={title}
      changed={reason.trim() !== current}
      onApply={() => onApply(reason.trim() || null)}
      onRemove={current ? () => onApply(null) : undefined}
      removeLabel={t('studio.edit.reason.remove')}
      onClose={onClose}
    >
      <label className="block space-y-1.5 text-xs font-semibold text-slate-400">
        <span>{t('studio.edit.reason')}</span>
        <input type="text" value={reason} maxLength={TEXT_LIMITS.reason} onChange={(e) => setReason(e.target.value)} className={inputClass} />
      </label>
      <p className="text-xs text-slate-400">{t('studio.edit.reason.note', { file })}</p>
    </TextDialog>
  );
}
