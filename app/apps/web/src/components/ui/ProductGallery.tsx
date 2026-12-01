import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type TouchEvent } from 'react';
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
type ViewerFrame = { slide: Slide; index: number; total: number };
type ViewerState = { open: boolean; frame: ViewerFrame | null };

const CLOSED_VIEWER: ViewerState = { open: false, frame: null };

const SWIPE_THRESHOLD_PX = 48;

export const hasGalleryImages = (images: readonly GalleryImage[] | undefined): boolean => (images?.length ?? 0) > 0;

const useGallerySlides = (coverUrl: string | null, images: readonly GalleryImage[] | undefined, title: string) => {
  const t = useTranslations();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const slides = useMemo(() => {
    const seen = new Set<string>();
    const cover = coverUrl === null ? [] : [images?.find((image) => image.url === coverUrl) ?? { url: coverUrl, alt: '' }];
    const candidates = [...cover, ...(images ?? [])];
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

const useGalleryViewer = (slides: readonly Slide[]) => {
  const [viewer, setViewer] = useState(CLOSED_VIEWER);
  const opener = useRef<HTMLButtonElement | null>(null);
  const primaryTrigger = useRef<HTMLButtonElement>(null);
  const fallback = useRef<HTMLDivElement>(null);
  const { open, frame } = viewer;

  if (open && frame !== null) {
    const match = slides.findIndex((slide) => slide.url === frame.slide.url);
    const index = match === -1 ? Math.min(frame.index, slides.length - 1) : match;
    const slide = slides[index];
    if (slide === undefined) setViewer({ open: false, frame });
    else if (slide !== frame.slide || index !== frame.index || slides.length !== frame.total) {
      setViewer({ open: true, frame: { slide, index, total: slides.length } });
    }
  }

  const select = (index: number) => {
    const slide = slides[index];
    if (slide !== undefined) setViewer({ open: true, frame: { slide, index, total: slides.length } });
  };
  const openFrom = (event: MouseEvent<HTMLButtonElement>, index: number) => {
    opener.current = event.currentTarget;
    select(index);
  };

  return {
    primaryTrigger,
    fallback,
    openFrom,
    viewerProps: {
      open,
      frame,
      onNavigate: select,
      onClose: () => setViewer((previous) => ({ ...previous, open: false })),
      onExited: () => {
        setViewer(CLOSED_VIEWER);
        const trigger = opener.current?.isConnected === true ? opener.current : primaryTrigger.current;
        opener.current = null;
        (trigger ?? fallback.current)?.focus();
      },
    },
  };
};

const ProductImageViewer = ({ title, open, frame, onNavigate, onClose, onExited, onImageError }: {
  title: string;
  open: boolean;
  frame: ViewerFrame | null;
  onNavigate: (index: number) => void;
  onClose: () => void;
  onExited: () => void;
  onImageError: (url: string) => void;
}) => {
  const t = useTranslations();
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const titleId = useId();
  const touchStart = useRef<{ x: number; y: number; id: number } | null>(null);

  const step = (delta: number) => {
    if (!open || frame === null || frame.total < 2) return;
    onNavigate((frame.index + delta + frame.total) % frame.total);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? -1 : 1);
  };
  const resetTouch = () => { touchStart.current = null; };
  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    touchStart.current = event.touches.length === 1 && touch !== undefined
      ? { x: touch.clientX, y: touch.clientY, id: touch.identifier }
      : null;
  };
  const onTouchMove = (event: TouchEvent) => {
    if (event.touches.length !== 1) resetTouch();
  };
  const onTouchEnd = (event: TouchEvent) => {
    const start = touchStart.current;
    const end = event.changedTouches[0];
    resetTouch();
    if (start === null || end === undefined || end.identifier !== start.id || event.touches.length !== 0 || event.changedTouches.length !== 1) return;
    const dx = end.clientX - start.x;
    const dy = end.clientY - start.y;
    if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      disableRestoreFocus
      slotProps={{ transition: { onExited: () => { resetTouch(); onExited(); } } }}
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
        {frame === null ? null : (
          <>
            <Box component="figure" sx={{ m: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem', flex: fullScreen ? '1 1 0' : 'none', minHeight: 0 }}>
              <ProductViewerStage onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={resetTouch}>
                <img
                  key={frame.slide.url}
                  src={frame.slide.url}
                  alt={frame.slide.alt}
                  decoding="async"
                  onError={() => onImageError(frame.slide.url)}
                  data-testid="product-gallery-viewer-image"
                />
              </ProductViewerStage>
              {frame.slide.caption === '' ? null : (
                <ProductViewerCaption component="figcaption">{frame.slide.caption}</ProductViewerCaption>
              )}
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', columnGap: '0.75rem' }}>
              {frame.total < 2 ? null : (
                <IconButton onClick={() => step(-1)} aria-label={t.productGallery.previous}>
                  <ChevronIcon direction="left" />
                </IconButton>
              )}
              <Typography variant="body2" color="text.secondary" aria-live="polite" data-testid="product-gallery-position">
                {t.productGallery.position({ position: frame.index + 1, total: frame.total })}
              </Typography>
              {frame.total < 2 ? null : (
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
  const showGallery = hasGalleryImages(images);
  const { primaryTrigger, fallback, openFrom, viewerProps } = useGalleryViewer(showGallery ? slides : []);
  const [primary, ...rest] = slides;
  const total = slides.length;

  return (
    <>
      {!showGallery ? (
        <Cover src={coverUrl} title={title} alt={title} frame={frame} whenMissing={whenMissing} testId={testId} fallbackTestId={fallbackTestId} />
      ) : primary === undefined ? (
        <Box ref={fallback} tabIndex={-1} role="group" aria-label={title}>
          <Cover src={null} title={title} alt={title} frame={frame} fallbackTestId={fallbackTestId} />
        </Box>
      ) : (
        <Stack useFlexGap spacing="0.5rem" data-testid="product-gallery">
          <ProductGalleryTrigger
            ref={primaryTrigger}
            frame={frame}
            onClick={(event) => openFrom(event, 0)}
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
                  onClick={(event) => openFrom(event, index + 1)}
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
        </Stack>
      )}
      <ProductImageViewer title={title} {...viewerProps} onImageError={markFailed} />
    </>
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
  const { primaryTrigger, fallback, openFrom, viewerProps } = useGalleryViewer(slides);
  const [primary] = slides;
  const total = slides.length;

  return (
    <>
      {primary === undefined ? (
        <Box ref={fallback} tabIndex={-1} role="group" aria-label={title}>
          <Cover src={null} title={title} alt={title} frame={frame} />
        </Box>
      ) : (
        <ProductGalleryTrigger
          ref={primaryTrigger}
          frame={frame}
          onClick={(event) => openFrom(event, 0)}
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
      )}
      <ProductImageViewer title={title} {...viewerProps} onImageError={markFailed} />
    </>
  );
};
