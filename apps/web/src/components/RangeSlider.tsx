import React, { useId } from 'react';

export interface RangeSliderProps {
  label: string;
  value: number;
  range: { readonly min: number; readonly max: number; readonly step: number };
  /** Shown after the value, such as "%". */
  unit: string;
  onChange: (value: number) => void;
}

export function RangeSlider({
  label,
  value,
  range,
  unit,
  onChange,
}: RangeSliderProps): React.JSX.Element {
  const id = useId();
  return (
    <div className="flex min-w-0 items-center gap-2.5 text-xs text-slate-400">
      <label htmlFor={id} className="shrink-0 font-semibold">
        {label}
      </label>
      <input
        id={id}
        type="range"
        min={range.min}
        max={range.max}
        step={range.step}
        value={value}
        aria-valuetext={`${value}${unit}`}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full min-w-0 max-w-56 cursor-pointer accent-rose-500"
      />
      <output htmlFor={id} className="w-10 shrink-0 font-mono text-slate-200">
        {value}
        {unit}
      </output>
    </div>
  );
}
