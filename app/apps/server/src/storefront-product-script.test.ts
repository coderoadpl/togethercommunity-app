// @vitest-environment jsdom

import { runInThisContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STOREFRONT_PRODUCT_SCRIPT } from './storefront-product-script.js';

const page = (name: string) => `<title>${name}</title><main data-storefront-product><h1>${name}</h1></main>`;

const openPage = (path: string) => {
  window.history.replaceState(null, '', path);
  document.body.innerHTML = '<main data-storefront-product><h1>Small</h1></main>';
  const answers: Array<{ address: string; succeed: (name: string) => void; fail: () => void }> = [];
  const fetchPage = (address: string) => new Promise((resolve, reject) => {
    answers.push({
      address,
      succeed: (name) => { resolve({ ok: true, redirected: false, text: async () => page(name) }); },
      fail: () => { reject(new Error('Connection lost')); },
    });
  });
  const navigation = { assign: vi.fn(), reload: vi.fn() };
  vi.stubGlobal('fetch', fetchPage);
  vi.stubGlobal('location', {
    ...navigation,
    get pathname() { return window.document.location.pathname; },
    get search() { return window.document.location.search; },
  });
  runInThisContext(STOREFRONT_PRODUCT_SCRIPT);
  const visit = (address: string) => {
    window.history.replaceState(null, '', address);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };
  const shown = () => document.querySelector('h1')?.textContent;
  return { answers, navigation, visit, shown };
};

const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('variant history of the product page script', () => {
  const removals: Array<() => void> = [];
  beforeEach(() => {
    const add = window.addEventListener.bind(window);
    vi.stubGlobal('addEventListener', (type: string, listener: EventListener) => {
      add(type, listener);
      removals.push(() => { window.removeEventListener(type, listener); });
    });
  });
  afterEach(() => {
    for (const remove of removals.splice(0)) remove();
    vi.unstubAllGlobals();
  });

  it('shows the variant of the address the buyer went back to', async () => {
    const { answers, visit, shown } = openPage('/p/small');
    visit('/p/large');
    answers[0]?.succeed('Large');
    await settled();

    expect(answers.map(({ address }) => address)).toEqual(['/p/large']);
    expect(shown()).toBe('Large');
  });

  it.each(['success', 'failure'] as const)('keeps the shown variant across Back then Forward when the older load ends late in %s', async (outcome) => {
    const { answers, navigation, visit, shown } = openPage('/p/small');
    visit('/p/large');
    visit('/p/small');
    if (outcome === 'success') answers[0]?.succeed('Large');
    else answers[0]?.fail();
    await settled();

    expect(answers).toHaveLength(1);
    expect(shown()).toBe('Small');
    expect(navigation.reload).not.toHaveBeenCalled();
    expect(navigation.assign).not.toHaveBeenCalled();
  });

  it('reloads when the load of the current address fails', async () => {
    const { answers, navigation, visit } = openPage('/p/small');
    visit('/p/large');
    answers[0]?.fail();
    await settled();

    expect(navigation.reload).toHaveBeenCalledOnce();
  });
});
