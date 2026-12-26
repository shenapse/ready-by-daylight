import React from 'react';
import { FileImage } from 'lucide-react';

/** Covers the page while files are dragged over it. */
export function DropOverlay({ title, hint }: { title: string; hint: string }): React.JSX.Element {
  return (
    <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-xs">
      <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-sky-500/80 bg-[#111623] px-10 py-8 text-center shadow-2xl">
        <FileImage className="h-12 w-12 text-sky-300" />
        <p className="text-lg font-bold text-white">{title}</p>
        <p className="text-sm text-slate-400">{hint}</p>
      </div>
    </div>
  );
}
