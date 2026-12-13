import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/** Server-rendered controls must not accept changes before React can handle them. */
export function useHydrated() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
