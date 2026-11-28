import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent, type TouchEvent } from 'react';
import { Box, Dialog, IconButton, Stack, SvgIcon, Typography, useMediaQuery, useTheme } from '@mui/material';

import { useTranslations } from '../../i18n/index.js';
import {
  CoverImageElement,
  ProductGalleryCountBadge,
  ProductGalleryStrip,
  ProductGalleryThumbButton,
  ProductGalleryThumbImage,
  ProductGalleryTrigger,
  ProductViewerCaption,
  ProductViewerStage,
  type CoverFrame,
} from '../../theme.js';
import { Cover } from './Cover.js';

export type GalleryImage = { url: string; alt: string };

type Slide = { url: string; alt: string; caption: string };

const SWIPE_THRESHOLD_PX = 48;

export const hasGalleryImages = (images: readonly GalleryImage[] | undefined): boolean => (images?.length ?? 0) > 0;

const useGallerySlides = (coverUrl: string | null, images: readonly GalleryImage[] | undefined, title: string) => {
  const t = useTranslations();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const slides = useMemo(() => {
    const seen = new Set<string>();
    const candidates = [...(coverUrl === null ? [] : [{ url: coverUrl, alt: '' }]), ...(images ?? [])];
    return candidates
      .filter((image) => {
        if (seen.has(image.url) || failed.has(image.url)) return false;
        seen.add(image.url);
        return true;
      })
      .map((image, index): Slide => {
        const caption = image.alt.trim();
        return { url: image.url, caption, alt: caption === '' ? t.productGallery.imageAlt({ title, position: index + 1 }) : caption };
      });
  }, [coverUrl, failed, images, t, title]);
  const markFailed = useCallback((url: string) => {
    setFailed((previous) => (previous.has(url) ? previous : new Set(previous).add(url)));
  }, []);
  return { slides, markFailed };
};

const ChevronIcon = ({ direction }: { direction: 'left' | 'right' }) => (
  <SvgIcon stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden viewBox="0 0 24 24">
    <path d={direction === 'left' ? 'm15 18-6-6 6-6' : 'm9 18 6-6-6-6'} />
  </SvgIcon>
);

const CloseIcon = () => (
  <SvgIcon stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden viewBox="0 0 24 24">
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </SvgIcon>
);

const ProductImageViewer = ({ title, slides, index, onNavigate, onClose, onImageError }: {
  title: string;
  slides: readonly Slide[];
  index: number | null;
  onNavigate: (index: number) => void;
  onClose: () => void;
  onImageError: (url: string) => void;
}) => {
  const t = useTranslations();
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const titleId = useId();
  const touchStartX = useRef<number | null>(null);
  const total = slides.length;
  const current = index === null ? null : Math.min(index, total - 1);
  const slide = current === null ? undefined : slides[current];

  const step = (delta: number) => {
    if (current === null || total < 2) return;
    onNavigate((current + delta + total) % total);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? -1 : 1);
  };
  const onTouchStart = (event: TouchEvent) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (event: TouchEvent) => {
    const start = touchStartX.current;
    const end = event.changedTouches[0]?.clientX;
    touchStartX.current = null;
    if (start === null || end === undefined || Math.abs(end - start) < SWIPE_THRESHOLD_PX) return;
    step(end < start ? 1 : -1);
  };

  return (
    <Dialog
      open={slide !== undefined}
      onClose={onClose}
      onKeyDown={onKeyDown}
      fullScreen={fullScreen}
      fullWidth
      maxWidth="md"
      aria-labelledby={titleId}
      data-testid="product-gallery-viewer"
      {...(reducedMotion ? { transitionDuration: 0 } : {})}
    >
      <Stack useFlexGap spacing="0.75rem" sx={{ p: { xs: '0.75rem', sm: '1rem' }, height: fullScreen ? '100%' : 'auto' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', columnGap: '0.75rem' }}>
          <Typography id={titleId} variant="h3" component="h2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {t.productGallery.viewerLabel({ title })}
          </Typography>
          <IconButton onClick={onClose} aria-label={t.productGallery.close} sx={{ flexShrink: 0 }}>
            <CloseIcon />
          </IconButton>
        </Box>
        {slide === undefined || current === null ? null : (
          <>
            <Box component="figure" sx={{ m: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem', flex: fullScreen ? '1 1 0' : 'none', minHeight: 0 }}>
              <ProductViewerStage onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
                <img
                  key={slide.url}
                  src={slide.url}
                  alt={slide.alt}
                  decoding="async"
                  onError={() => onImageError(slide.url)}
                  data-testid="product-gallery-viewer-image"
                />
              </ProductViewerStage>
              {slide.caption === '' ? null : (
                <ProductViewerCaption component="figcaption">{slide.caption}</ProductViewerCaption>
              )}
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', columnGap: '0.75rem' }}>
              {total < 2 ? null : (
                <IconButton onClick={() => step(-1)} aria-label={t.productGallery.previous}>
                  <ChevronIcon direction="left" />
                </IconButton>
              )}
              <Typography variant="body2" color="text.secondary" aria-live="polite" data-testid="product-gallery-position">
                {t.productGallery.position({ position: current + 1, total })}
              </Typography>
              {total < 2 ? null : (
                <IconButton onClick={() => step(1)} aria-label={t.productGallery.next}>
                  <ChevronIcon direction="right" />
                </IconButton>
              )}
            </Box>
          </>
        )}
      </Stack>
    </Dialog>
  );
};

/** Without additional images this is exactly the page's previous `Cover`, so captured screens stay unchanged. */
export const ProductGallery = ({
  coverUrl,
  images,
  title,
  frame = 'standalone',
  whenMissing = 'omit',
  testId,
  fallbackTestId,
}: {
  coverUrl: string | null;
  images?: readonly GalleryImage[] | undefined;
  title: string;
  frame?: CoverFrame;
  whenMissing?: 'fallback' | 'omit';
  testId?: string | undefined;
  fallbackTestId?: string | undefined;
}) => {
  const t = useTranslations();
  const { slides, markFailed } = useGallerySlides(coverUrl, images, title);
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  if (!hasGalleryImages(images)) {
    return <Cover src={coverUrl} title={title} alt={title} frame={frame} whenMissing={whenMissing} testId={testId} fallbackTestId={fallbackTestId} />;
  }
  const [primary, ...rest] = slides;
  if (primary === undefined) {
    return <Cover src={null} title={title} alt={title} frame={frame} fallbackTestId={fallbackTestId} />;
  }
  const total = slides.length;

  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="product-gallery">
      <ProductGalleryTrigger
        frame={frame}
        onClick={() => setOpenIndex(0)}
        aria-label={t.productGallery.enlarge({ position: 1, total, alt: primary.alt })}
      >
        <CoverImageElement
          key={primary.url}
          frame={frame}
          src={primary.url}
          alt={primary.alt}
          loading="eager"
          onError={() => markFailed(primary.url)}
          data-testid={testId}
        />
      </ProductGalleryTrigger>
      {rest.length === 0 ? null : (
        <ProductGalleryStrip data-testid="product-gallery-strip">
          {rest.map((slide, index) => (
            <ProductGalleryThumbButton
              key={slide.url}
              onClick={() => setOpenIndex(index + 1)}
              aria-label={t.productGallery.thumbnail({ position: index + 2, total, alt: slide.alt })}
              data-testid="product-gallery-thumbnail"
            >
              <ProductGalleryThumbImage
                src={slide.url}
                alt=""
                width={72}
                height={41}
                loading="lazy"
                decoding="async"
                onError={() => markFailed(slide.url)}
              />
            </ProductGalleryThumbButton>
          ))}
        </ProductGalleryStrip>
      )}
      <ProductImageViewer
        title={title}
        slides={slides}
        index={openIndex}
        onNavigate={setOpenIndex}
        onClose={() => setOpenIndex(null)}
        onImageError={markFailed}
      />
    </Stack>
  );
};

export const ProductGalleryThumb = ({
  coverUrl,
  images,
  title,
  frame = 'card',
  testId = 'product-gallery-thumb',
}: {
  coverUrl: string | null;
  images?: readonly GalleryImage[] | undefined;
  title: string;
  frame?: CoverFrame;
  testId?: string;
}) => {
  const t = useTranslations();
  const { slides, markFailed } = useGallerySlides(coverUrl, images, title);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [primary] = slides;
  if (primary === undefined) return <Cover src={null} title={title} alt={title} frame={frame} />;
  const total = slides.length;

  return (
    <>
      <ProductGalleryTrigger
        frame={frame}
        onClick={() => setOpenIndex(0)}
        aria-label={t.productGallery.openGallery({ title, count: total })}
        data-testid={testId}
      >
        <CoverImageElement
          key={primary.url}
          frame={frame}
          src={primary.url}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => markFailed(primary.url)}
        />
        {total < 2 ? null : (
          <ProductGalleryCountBadge aria-hidden data-testid="product-gallery-count">
            {t.productGallery.morePhotos({ count: total - 1 })}
          </ProductGalleryCountBadge>
        )}
      </ProductGalleryTrigger>
      <ProductImageViewer
        title={title}
        slides={slides}
        index={openIndex}
        onNavigate={setOpenIndex}
        onClose={() => setOpenIndex(null)}
        onImageError={markFailed}
      />
    </>
  );
};
