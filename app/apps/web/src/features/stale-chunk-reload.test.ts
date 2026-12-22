import { afterEach, describe, expect, it, vi } from 'vitest';

import { installStaleChunkReload } from '../lib/stale-chunk-reload.js';
import { sessionFlag } from '../theme-mode.js';

const createTarget = () => {
  const listeners = new Map<string, (event: Event) => void>();
  const reload = vi.fn();
  installStaleChunkReload({
    addEventListener: (type, listener) => {
      listeners.set(type, listener);
    },
    location: { reload },
  }, sessionFlag);
  const failPreload = (payload: unknown) => {
    listeners.get('vite:preloadError')?.(Object.assign(new Event('vite:preloadError'), { payload }));
  };
  return { failPreload, reload };
};

describe('installStaleChunkReload', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('reloads once when a chunk of a replaced build fails to load', () => {
    const { failPreload, reload } = createTarget();

    failPreload(new Error('Failed to fetch dynamically imported module: /assets/panel-old.js'));

    expect(reload).toHaveBeenCalledTimes(1);
    expect(
      window.sessionStorage.getItem('tanstack_router_reload:Failed to fetch dynamically imported module: /assets/panel-old.js'),
    ).toBe('1');
  });

  it('leaves the page alone when the same chunk fails again after the reload', () => {
    const error = new Error('Failed to fetch dynamically imported module: /assets/member-old.js');
    createTarget().failPreload(error);
    const afterReload = createTarget();

    afterReload.failPreload(error);

    expect(afterReload.reload).not.toHaveBeenCalled();
  });

  it('reloads again for a different chunk', () => {
    const { failPreload, reload } = createTarget();

    failPreload(new Error('Failed to fetch dynamically imported module: /assets/panel-old.js'));
    failPreload(new Error('Failed to fetch dynamically imported module: /assets/checkout-old.js'));

    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('guards an event without an error payload under one shared key', () => {
    const { failPreload, reload } = createTarget();

    failPreload(undefined);
    failPreload('not an error');

    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem('tanstack_router_reload:')).toBe('1');
  });

  it('respects a reload already requested by TanStack Router', () => {
    const error = new Error('Failed to fetch dynamically imported module: /assets/login-old.js');
    window.sessionStorage.setItem(`tanstack_router_reload:${error.message}`, '1');
    const { failPreload, reload } = createTarget();

    failPreload(error);

    expect(reload).not.toHaveBeenCalled();
  });

  it('never reloads when session storage is unavailable', () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new Error('Storage is disabled');
    });
    const { failPreload, reload } = createTarget();

    failPreload(new Error('Failed to fetch dynamically imported module: /assets/panel-old.js'));

    expect(reload).not.toHaveBeenCalled();
  });
});
