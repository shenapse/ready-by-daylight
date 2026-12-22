import React from 'react';
import type { ValidationDiagnostic } from '@rbd/core';

/** Validation errors and warnings with their file and line. */
export function Diagnostics({ items }: { items: ValidationDiagnostic[] }): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <ul className="max-h-72 space-y-1.5 overflow-y-auto text-xs">
      {items.map((item, index) => (
        <li
          key={index}
          className={`rounded-lg border px-3 py-2 ${
            item.severity === 'error'
              ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
              : 'border-amber-500/40 bg-amber-950/25 text-amber-200'
          }`}
        >
          <span className="font-mono">
            {item.file}
            {item.line ? `:${item.line}` : ''}
          </span>{' '}
          {item.message}
          {item.suggestions && item.suggestions.length > 0 && (
            <span className="block font-mono text-[11px] opacity-75">→ {item.suggestions.join(' / ')}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
