import React, { useId } from 'react';
import { useI18n } from '../i18n';
import { DISPLAY_SCALE, parseDisplayScale } from '../lib/displayScale';

export interface DisplaySizeSliderProps {
  /** Percentage, see DISPLAY_SCALE. */
  scale: number;
  onChange: (scale: number) => void;
  /** Defaults to "Display size". */
  label?: string;
}

export function DisplaySizeSlider({
  scale,
  onChange,
  label,
}: DisplaySizeSliderProps): React.JSX.Element {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="flex min-w-0 items-center gap-2.5 text-xs text-slate-400">
      <label htmlFor={id} className="shrink-0 font-semibold">
        {label ?? t('explorer.rules.displaySize')}
      </label>
      <input
        id={id}
        type="range"
        min={DISPLAY_SCALE.min}
        max={DISPLAY_SCALE.max}
        step={DISPLAY_SCALE.step}
        value={scale}
        aria-valuetext={`${scale}%`}
        onChange={(e) => onChange(parseDisplayScale(e.target.value))}
        className="w-full min-w-0 max-w-56 cursor-pointer accent-rose-500"
      />
      <output htmlFor={id} className="w-10 shrink-0 font-mono text-slate-200">
        {scale}%
      </output>
    </div>
  );
}
