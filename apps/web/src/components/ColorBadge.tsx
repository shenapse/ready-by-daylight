import React from 'react';

export interface ColorBadgeProps {
  label: string;
  /** Any CSS color; used as a translucent background. */
  color?: string;
}

export function ColorBadge({ label, color = '#94a3b8' }: ColorBadgeProps): React.JSX.Element {
  return (
    <span
      className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-slate-100"
      style={{ backgroundColor: `color-mix(in srgb, ${color} 25%, transparent)` }}
    >
      {label}
    </span>
  );
}
