import React, { createContext, useContext, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { foldKey } from '../../lib/reveal';

// How the author left each place: searches, filters, what is unfolded and how far lists were scrolled.
// It lasts as long as the editor is open. Nothing here is part of the rules, nor input for them.

export type ViewMemory = Map<string, unknown>;

export const createViewMemory = (): ViewMemory => new Map();

export const ViewMemoryContext = createContext<ViewMemory | null>(null);

function useViewMemory(): ViewMemory {
  const [own] = useState(createViewMemory);
  return useContext(ViewMemoryContext) ?? own;
}

/** A state that is still there when the author comes back. `id` names it within the whole editor. */
export function useKept<T>(id: string, initial: T): [T, (next: T) => void] {
  const memory = useViewMemory();
  const [, render] = useReducer((count: number) => count + 1, 0);
  // Only what the state starts with counts, as with `useState`.
  const start = useMemo(() => initial, [memory, id]);
  const value = memory.has(id) ? (memory.get(id) as T) : start;
  return [
    value,
    (next) => {
      memory.set(id, next);
      render();
    },
  ];
}

/**
 * Whether a card is unfolded. What it started with is kept as well: a list that grows or shrinks while the
 * author works on it, or is elsewhere, does not fold or unfold by itself.
 */
export function useFold(card: string, openAtFirst: boolean): [boolean, (next: boolean) => void] {
  const memory = useViewMemory();
  const key = foldKey(card);
  if (!memory.has(key)) memory.set(key, openAtFirst);
  return useKept(key, openAtFirst);
}

/** A `<details>` that stays as the author left it. Without an `id`, only for as long as it is on display. */
export function KeptDetails({ id, open = false, ...props }: { id?: string; open?: boolean } & Omit<React.ComponentProps<'details'>, 'id' | 'open' | 'onToggle'>): React.JSX.Element {
  const own = useId();
  const [shown, setShown] = useKept(`details:${id ?? own}`, open);
  return (
    <details
      {...props}
      open={shown}
      onToggle={(e) => {
        if (e.currentTarget.open !== shown) setShown(e.currentTarget.open);
      }}
    />
  );
}

/** Keeps how far a box with a scrollbar of its own was scrolled. Another `id` is another list, from its top. */
export function useKeptScroll<E extends HTMLElement>(id: string): { ref: React.RefObject<E | null>; onScroll: (event: React.UIEvent<E>) => void } {
  const memory = useViewMemory();
  const ref = useRef<E>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = (memory.get(`list:${id}`) as number | undefined) ?? 0;
  }, [memory, id]);
  return { ref, onScroll: (event) => void memory.set(`list:${id}`, event.currentTarget.scrollTop) };
}
