const PRELOAD_ERROR_EVENT = 'vite:preloadError';
const RELOADED_KEY_PREFIX = 'tanstack_router_reload:';

interface StaleChunkReloadTarget {
  addEventListener: (type: typeof PRELOAD_ERROR_EVENT, listener: (event: Event) => void) => void;
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>;
  location: Pick<Location, 'reload'>;
}

const preloadErrorMessage = (event: Event): string => {
  if (!('payload' in event) || !(event.payload instanceof Error)) return '';
  return event.payload.message;
};

const markReloaded = (storage: StaleChunkReloadTarget['sessionStorage'], key: string): boolean => {
  try {
    if (storage.getItem(key) !== null) return false;
    storage.setItem(key, '1');
    return true;
  } catch {
    return false;
  }
};

export const installStaleChunkReload = (target: StaleChunkReloadTarget): void => {
  target.addEventListener(PRELOAD_ERROR_EVENT, (event) => {
    const key = `${RELOADED_KEY_PREFIX}${preloadErrorMessage(event)}`;
    if (markReloaded(target.sessionStorage, key)) target.location.reload();
  });
};
