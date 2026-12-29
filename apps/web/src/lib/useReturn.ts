import { type MouseEvent, useCallback, useEffect, useRef } from 'react';
import { type NavigateOptions, useRouter } from '@tanstack/react-router';
import { dialogHistory } from './dialogHistory';

/**
 * Leaves a page that is done with, such as an editor or something just deleted. Whoever came from `to` goes
 * back there, and otherwise it takes the place of this page: either way, Back does not lead here again.
 * Nothing happens once the person has moved on by themselves.
 */
export function useReturnTo(): (to: NavigateOptions) => void {
  const router = useRouter({ warn: false });
  const isHere = useRef(false);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);
  return useCallback(
    (to) => {
      if (!isHere.current) return;
      if (dialogHistory?.previousPath() === router.buildLocation(to as never).pathname) router.history.back();
      else void router.navigate({ ...to, replace: true } as never);
    },
    [router],
  );
}

/** For a link that leads back, such as to the list: the same as the Back button for whoever came from there. */
export function useReturnClick(): (event: MouseEvent<HTMLAnchorElement>) => void {
  const router = useRouter({ warn: false });
  return useCallback(
    (event) => {
      const isPlain = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
      if (!isPlain || dialogHistory?.previousPath() !== event.currentTarget.pathname) return;
      event.preventDefault();
      router.history.back();
    },
    [router],
  );
}
