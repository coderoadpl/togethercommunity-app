export const STOREFRONT_PRODUCT_SCRIPT = `
(() => {
  const productOf = (page) => page.querySelector('[data-storefront-product]');
  const addressOf = (url) => url.pathname + url.search;
  let shownAddress = addressOf(location);
  let latestRequest = 0;

  const load = async (address) => {
    const response = await fetch(address, { credentials: 'same-origin' });
    if (!response.ok || response.redirected) return null;
    const page = document.createElement('template');
    page.innerHTML = await response.text();
    return page.content;
  };

  const show = async (address) => {
    document.dispatchEvent(new Event('storefront-product-loading'));
    latestRequest += 1;
    const request = latestRequest;
    const page = await load(address).catch(() => null);
    if (request !== latestRequest) return false;
    const next = page === null ? null : productOf(page);
    const current = productOf(document);
    if (next === null || current === null) throw new Error('No product page');
    current.replaceWith(document.adoptNode(next));
    document.title = page.querySelector('title').textContent;
    shownAddress = address;
    document.dispatchEvent(new Event('storefront-product-shown'));
    return true;
  };

  const chosenAddress = (link) => {
    const url = new URL(link.href);
    const quantity = document.querySelector('[data-storefront-product] input[name="quantity"]');
    if (quantity !== null && quantity.validity.valid) {
      if (Number(quantity.value) > 1) url.searchParams.set('quantity', quantity.value);
      else url.searchParams.delete('quantity');
    }
    return addressOf(url);
  };

  document.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[data-variant]') : null;
    if (link === null) return;
    event.preventDefault();
    const address = chosenAddress(link);
    show(address).then((shown) => {
      if (!shown) return;
      history.pushState(null, '', address);
      document.querySelector('a[data-variant][aria-current]')?.focus();
    }).catch(() => location.assign(address));
  });

  addEventListener('popstate', () => {
    latestRequest += 1;
    const address = addressOf(location);
    if (address === shownAddress) document.dispatchEvent(new Event('storefront-product-shown'));
    else show(address).catch(() => location.reload());
  });
})();
`;
