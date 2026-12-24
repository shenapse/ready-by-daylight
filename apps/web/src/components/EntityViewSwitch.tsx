import React from 'react';
import { LayoutGrid, LayoutList } from 'lucide-react';
import { useI18n } from '../i18n';
import type { EntityView } from '../lib/entityView';
import { SELECTED_SEGMENT } from './ui';

const VIEWS = [
  { view: 'detailed', Icon: LayoutList },
  { view: 'icons', Icon: LayoutGrid },
] as const;

export interface EntityViewSwitchProps {
  view: EntityView;
  onChange: (view: EntityView) => void;
}

export function EntityViewSwitch({ view, onChange }: EntityViewSwitchProps): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={t('common.view.label')}
      className="inline-flex shrink-0 rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5"
    >
      {VIEWS.map(({ view: option, Icon }) => (
        <button
          key={option}
          type="button"
          aria-pressed={view === option}
          aria-label={t(`common.view.${option}`)}
          title={t(`common.view.${option}`)}
          onClick={() => onChange(option)}
          className={`rounded-md px-2.5 py-1 ${
            view === option ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
