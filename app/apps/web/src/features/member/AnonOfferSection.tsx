import { useId, type ReactNode } from 'react';
import { Box, Button, Link as MuiLink, Typography } from '@mui/material';
import { Link } from '@tanstack/react-router';

import type { PublicOfferOutput } from '#core/contract/index.js';

import { hasGalleryImages, ProductGalleryThumb } from '../../components/ui/ProductGallery.js';
import { useLanguage, useTranslations } from '../../i18n/index.js';
import { useCheckoutLink } from './checkout-link.js';
import { useStorefrontLink, useSurfaceLink } from '../../host-surfaces.js';
import { formatOfferPriceTerms, formatPrice, type OfferPriceTerms } from '../../lib/format.js';
import { htmlToPlainText, markdownToPlainText, plainTextExcerpt } from './plain-text.js';
import { CourseCardRoot, DataValue, EmberCtaLink } from '../../theme.js';
import { TileSection } from './StartPage.js';

type OfferProduct = PublicOfferOutput['products'][number];
type OfferSalesLink = PublicOfferOutput['salesLinks'][number];

export const offerProductPrices = (product: OfferProduct): OfferPriceTerms[] =>
  product.prices.length > 0
    ? product.prices
    : [{ kind: 'one_time', interval: null, amountCents: product.priceCents, currency: product.currency }];

const offerProductSoldOut = (product: OfferProduct): boolean =>
  product.stock.soldOut && product.variants.every((variant) => variant.soldOut);

export const useOfferPriceFormatter = () => {
  const t = useTranslations();
  const { language } = useLanguage();
  const labels = {
    free: t.common.free,
    oneTime: t.common.priceOneTime,
    monthly: t.common.priceMonthly,
    yearly: t.common.priceYearly,
  };
  return (price: OfferPriceTerms) => formatOfferPriceTerms(price, language, labels);
};

export const uniqueOfferProducts = (products: readonly OfferProduct[]): OfferProduct[] => {
  const seen = new Set<string>();
  return products.filter((product) => {
    if (seen.has(product.id)) return false;
    seen.add(product.id);
    return true;
  });
};

const OfferCard = ({
  testId,
  heading,
  gallery,
  description,
  price,
  renderAction,
}: {
  testId: string;
  heading: string;
  gallery?: ReactNode;
  description?: string | undefined;
  price: string;
  renderAction: (headingId: string) => ReactNode;
}) => {
  const headingId = useId();
  return (
    <CourseCardRoot data-testid={testId}>
      <Box sx={{ p: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', flexGrow: 1 }}>
        <Typography id={headingId} variant="h3" component="h3" color="text.primary">
          {heading}
        </Typography>
        {gallery}
        {description ? (
          <Typography
            variant="body2"
            color="text.secondary"
            data-testid={`${testId}-description`}
            sx={{
              display: '-webkit-box',
              WebkitLineClamp: 3,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              overflowWrap: 'anywhere',
            }}
          >
            {description}
          </Typography>
        ) : null}
        <Typography variant="body1" component="p" data-testid={`${testId}-price`}>
          <DataValue>{price}</DataValue>
        </Typography>
        <Box sx={{ mt: 'auto', pt: '0.25rem' }}>{renderAction(headingId)}</Box>
      </Box>
    </CourseCardRoot>
  );
};

const StorefrontCta = ({ headingId, href, testId }: { headingId: string; href: string; testId: string }) => {
  const t = useTranslations();
  return (
    <EmberCtaLink
      id={`${headingId}-cta`}
      aria-labelledby={`${headingId}-cta ${headingId}`}
      component="a"
      href={href}
      variant="contained"
      size="small"
      data-testid={testId}
    >
      {t.anon.salesCta}
    </EmberCtaLink>
  );
};

const SoldOutLabel = ({ headingId, productId }: { headingId: string; productId: string }) => {
  const t = useTranslations();
  return (
    <Button
      id={`${headingId}-sold-out`}
      aria-labelledby={`${headingId}-sold-out ${headingId}`}
      variant="outlined"
      size="small"
      disabled
      data-testid={`offer-product-sold-out-${productId}`}
    >
      {t.checkout.soldOut}
    </Button>
  );
};

const ProductOfferCard = ({ product }: { product: OfferProduct }) => {
  const t = useTranslations();
  const formatTerms = useOfferPriceFormatter();
  const prices = offerProductPrices(product);
  const free = prices.every((price) => price.amountCents === 0);
  const soldOut = offerProductSoldOut(product);
  const checkout = useCheckoutLink()(product.id);
  const productPage = useStorefrontLink()({ kind: 'product', slug: product.slug });
  return (
    <OfferCard
      testId={`offer-product-${product.id}`}
      heading={product.title}
      gallery={hasGalleryImages(product.images) ? (
        <ProductGalleryThumb coverUrl={product.coverUrl} images={product.images} title={product.title} frame="standalone" />
      ) : null}
      description={plainTextExcerpt(htmlToPlainText(product.description))}
      price={prices.map(formatTerms).join(' · ')}
      renderAction={(headingId) => productPage !== null ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
          <StorefrontCta headingId={headingId} href={productPage} testId={`offer-product-cta-${product.id}`} />
          {soldOut ? <SoldOutLabel headingId={headingId} productId={product.id} /> : null}
        </Box>
      ) : soldOut ? (
        <SoldOutLabel headingId={headingId} productId={product.id} />
      ) : checkout === null ? null : (
        <EmberCtaLink
          id={`${headingId}-cta`}
          aria-labelledby={`${headingId}-cta ${headingId}`}
          component={Link}
          to={checkout}
          variant="contained"
          size="small"
          data-testid={`offer-product-cta-${product.id}`}
        >
          {free ? t.checkout.freeOrderIdle : t.anon.offerBuyCta}
        </EmberCtaLink>
      )}
    />
  );
};

const SalesLinkOfferCard = ({ salesLink }: { salesLink: OfferSalesLink }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const offerPath = `/offer/${encodeURIComponent(salesLink.slug)}`;
  const offer = useSurfaceLink()(offerPath) ?? offerPath;
  const storefront = useStorefrontLink()({ kind: 'bundle' });
  return (
    <OfferCard
      testId={`offer-sales-link-${salesLink.id}`}
      heading={salesLink.heading}
      description={plainTextExcerpt(markdownToPlainText(salesLink.description))}
      price={formatPrice(salesLink.totalCents, salesLink.currency, language)}
      renderAction={(headingId) => storefront !== null ? (
        <StorefrontCta headingId={headingId} href={storefront} testId={`offer-sales-link-cta-${salesLink.id}`} />
      ) : (
        <EmberCtaLink
          id={`${headingId}-cta`}
          aria-labelledby={`${headingId}-cta ${headingId}`}
          component="a"
          href={offer}
          variant="contained"
          size="small"
          data-testid={`offer-sales-link-cta-${salesLink.id}`}
        >
          {t.salesLinks.buyBundle}
        </EmberCtaLink>
      )}
    />
  );
};

export const AnonOfferSection = ({
  id,
  products,
  salesLinks,
}: {
  id: string;
  products: readonly OfferProduct[];
  salesLinks: readonly OfferSalesLink[];
}) => {
  const t = useTranslations();
  const shop = useStorefrontLink()({ kind: 'catalogue' });
  return (
    <TileSection
      title={t.anon.offersSection}
      id={id}
      testId="anon-offer"
      aside={shop === null ? undefined : <MuiLink href={shop} data-testid="anon-offer-shop">{t.anon.shopLink}</MuiLink>}
    >
      {products.map((product) => (
        <ProductOfferCard key={product.id} product={product} />
      ))}
      {salesLinks.map((salesLink) => (
        <SalesLinkOfferCard key={salesLink.id} salesLink={salesLink} />
      ))}
    </TileSection>
  );
};
