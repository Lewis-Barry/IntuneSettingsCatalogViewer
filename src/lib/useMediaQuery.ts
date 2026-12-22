'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * SSR-safe hook that tracks whether a CSS media query matches.
 * Returns `defaultValue` during SSR / first render, then updates to the real value.
 */
export function useMediaQuery(query: string, defaultValue = false): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const mql = window.matchMedia(query);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => defaultValue);
}

/** True when viewport is >= 768px (Tailwind `md` breakpoint) */
export function useIsDesktop(): boolean {
  return useMediaQuery('(min-width: 768px)', true);
}
