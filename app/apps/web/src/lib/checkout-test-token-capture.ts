let pending: string | null = null;

export const captureCheckoutTestToken = (target: Pick<Window, 'location' | 'history'>, parameter: string): void => {
  const hash = target.location.hash.replace(/^#/u, '');
  if (hash === '') return;
  const params = new URLSearchParams(hash);
  const token = params.get(parameter);
  if (token === null) return;
  params.delete(parameter);
  const rest = params.toString();
  target.history.replaceState(target.history.state, '', `${target.location.pathname}${target.location.search}${rest === '' ? '' : `#${rest}`}`);
  pending = token;
};

export const pendingCheckoutTestToken = (): string | null => pending;

export const forgetCheckoutTestToken = (): void => {
  pending = null;
};
