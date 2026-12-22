const PRELOAD_ERROR_EVENT = 'vite:preloadError';
const TANSTACK_ROUTER_RELOAD_PREFIX = 'tanstack_router_reload:';

interface StaleChunkReloadTarget {
  addEventListener: (type: typeof PRELOAD_ERROR_EVENT, listener: (event: Event) => void) => void;
  location: Pick<Location, 'reload'>;
}

const preloadErrorMessage = (event: Event): string => {
  if (!('payload' in event) || !(event.payload instanceof Error)) return '';
  return event.payload.message;
};

export const installStaleChunkReload = (
  target: StaleChunkReloadTarget,
  sessionFlag: (key: string) => { load: () => boolean; save: () => void },
): void => {
  target.addEventListener(PRELOAD_ERROR_EVENT, (event) => {
    const reloaded = sessionFlag(`${TANSTACK_ROUTER_RELOAD_PREFIX}${preloadErrorMessage(event)}`);
    if (reloaded.load()) return;
    reloaded.save();
    if (reloaded.load()) target.location.reload();
  });
};
