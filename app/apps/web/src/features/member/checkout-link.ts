import { useSurfaceLink } from '../../host-surfaces.js';

export const useCheckoutLink = (): ((productId: string | undefined) => string | null) => {
  const surfaceLink = useSurfaceLink();
  return (productId) => productId === undefined ? null : surfaceLink(`/checkout/${encodeURIComponent(productId)}`);
};
