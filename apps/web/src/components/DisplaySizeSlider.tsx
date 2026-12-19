import React from 'react';
import { useI18n } from '../i18n';
import { DISPLAY_SCALE, parseDisplayScale } from '../lib/displayScale';
import { RangeSlider } from './RangeSlider';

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
  return (
    <RangeSlider
      label={label ?? t('explorer.rules.displaySize')}
      value={scale}
      range={DISPLAY_SCALE}
      unit="%"
      onChange={(next) => onChange(parseDisplayScale(next))}
    />
  );
}
