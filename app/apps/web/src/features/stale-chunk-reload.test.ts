import { describe, expect, it, vi } from 'vitest';

import { installStaleChunkReload } from '../lib/stale-chunk-reload.js';

const createTarget = (storage: Pick<Storage, 'getItem' | 'setItem'> = window.sessionStorage) => {
  const listeners = new Map<string, (event: Event) => void>();
  const reload = vi.fn();
  installStaleChunkReload({
    addEventListener: (type, listener) => {
      listeners.set(type, listener);
    },
    sessionStorage: storage,
    location: { reload },
  });
  const failPreload = (payload: unknown) => {
    listeners.get('vite:preloadError')?.(Object.assign(new Event('vite:preloadError'), { payload }));
  };
  return { failPreload, reload };
};

describe('installStaleChunkReload', () => {
  it('reloads once when a chunk of a replaced build fails to load', () => {
    window.sessionStorage.clear();
    const { failPreload, reload } = createTarget();

    failPreload(new Error('Failed to fetch dynamically imported module: /assets/panel-old.js'));

    expect(reload).toHaveBeenCalledTimes(1);
    expect(
      window.sessionStorage.getItem('tanstack_router_reload:Failed to fetch dynamically imported module: /assets/panel-old.js'),
    ).toBe('1');
  });

  it('leaves the page alone when the same chunk fails again after the reload', () => {
    window.sessionStorage.clear();
    const error = new Error('Failed to fetch dynamically imported module: /assets/member-old.js');
    createTarget().failPreload(error);
    const afterReload = createTarget();

    afterReload.failPreload(error);

    expect(afterReload.reload).not.toHaveBeenCalled();
  });

  it('reloads again for a different chunk', () => {
    window.sessionStorage.clear();
    const { failPreload, reload } = createTarget();

    failPreload(new Error('Failed to fetch dynamically imported module: /assets/panel-old.js'));
    failPreload(new Error('Failed to fetch dynamically imported module: /assets/checkout-old.js'));

    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('guards an event without an error payload under one shared key', () => {
    window.sessionStorage.clear();
    const { failPreload, reload } = createTarget();

    failPreload(undefined);
    failPreload('not an error');

    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem('tanstack_router_reload:')).toBe('1');
  });

  it('never reloads when session storage is unavailable', () => {
    const { failPreload, reload } = createTarget({
      getItem: () => {
        throw new Error('Storage is disabled');
      },
      setItem: () => undefined,
    });

    failPreload(new Error('Failed to fetch dynamically imported module: /assets/panel-old.js'));

    expect(reload).not.toHaveBeenCalled();
  });
});
