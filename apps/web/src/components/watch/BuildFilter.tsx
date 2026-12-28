import React from 'react';
import { useI18n } from '../../i18n';
import { SELECTED_SEGMENT } from '../ui';

/** Narrows a list of builds. The labels carry the counts. */
export function BuildFilter<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={t('watch.builds.filter')}
      className="flex rounded-xl border border-slate-800 bg-[#090d16] p-1 max-sm:w-full sm:inline-flex"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition max-sm:flex-auto max-sm:px-1.5 ${
            option.value === value ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
