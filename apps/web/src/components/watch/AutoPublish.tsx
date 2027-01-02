import React from 'react';

/** Keeps one save out of a gallery that publishes by itself. */
export function AutoPublishOptOut({
  label,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}): React.JSX.Element {
  return (
    <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-slate-200">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 shrink-0" />
      {label}
    </label>
  );
}
