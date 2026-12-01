import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormHelperText,
  FormLabel,
  IconButton,
  Link,
  Stack,
  SvgIcon,
  TextField,
  Typography,
} from '@mui/material';

import { useTranslations } from '../../i18n/index.js';
import {
  ProductGalleryEditorItem,
  ProductGalleryEditorList,
  ProductGalleryEditorPosition,
  ProductGalleryEditorThumb,
  VisuallyHidden,
} from '../../theme.js';

export type GalleryDraftImage = { url: string; alt: string };

export type GalleryAppendFeedback = { severity: 'error' | 'success'; text: string };

export type GalleryUpdate = (current: readonly GalleryDraftImage[]) => {
  images?: GalleryDraftImage[];
  appendFeedback?: GalleryAppendFeedback;
};

export interface ProductGalleryEditorProps {
  id: string;
  testId: string;
  images: readonly GalleryDraftImage[];
  onChange: (update: GalleryUpdate) => void;
  appendFeedback?: GalleryAppendFeedback | undefined;
  maxImages: number;
  altMaxLength: number;
  accept: string;
  allowedContentTypes: readonly string[];
  maxBytes: number;
  isValidUrl: (url: string) => boolean;
  onUpload: (file: File, onUploaded: (url: string) => void) => boolean;
  uploading?: boolean;
  uploadError?: string | null;
  storageMissing?: boolean;
  error?: string | null;
  disabled?: boolean;
}

type ItemAction = 'earlier' | 'later' | 'remove';

const ADD_CONTROL = 'add';

const controlKey = (url: string, action: ItemAction) => `${action}:${url}`;

const ArrowIcon = ({ direction }: { direction: 'up' | 'down' }) => (
  <SvgIcon stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden viewBox="0 0 24 24">
    <path d={direction === 'up' ? 'm18 15-6-6-6 6' : 'm6 9 6 6 6-6'} />
  </SvgIcon>
);

const RemoveIcon = () => (
  <SvgIcon stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden viewBox="0 0 24 24">
    <path d="M3 6h18" />
    <path d="M8 6V4h8v2" />
    <path d="m19 6-1 14H6L5 6" />
  </SvgIcon>
);

const ImagePlaceholderIcon = () => (
  <SvgIcon aria-hidden viewBox="0 0 24 24">
    <path d="M21 19V5c0-1.1-.9-2-2-2H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2ZM8.5 11.5l2.5 3.01L14.5 10l4.5 6H5l3.5-4.5Z" />
  </SvgIcon>
);

const moveTo = (images: readonly GalleryDraftImage[], from: number, to: number): GalleryDraftImage[] => {
  const next = [...images];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return next;
  next.splice(to, 0, moved);
  return next;
};

export const ProductGalleryEditor = ({
  id,
  testId,
  images,
  onChange,
  appendFeedback,
  maxImages,
  altMaxLength,
  accept,
  allowedContentTypes,
  maxBytes,
  isValidUrl,
  onUpload,
  uploading = false,
  uploadError = null,
  storageMissing = false,
  error = null,
  disabled = false,
}: ProductGalleryEditorProps) => {
  const t = useTranslations();
  const [localError, setLocalError] = useState<string | null>(null);
  const [urlDraft, setUrlDraft] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [previousFeedback, setPreviousFeedback] = useState(appendFeedback);
  if (appendFeedback !== previousFeedback) {
    setPreviousFeedback(appendFeedback);
    if (appendFeedback !== undefined) setAnnouncement('');
  }
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const fileInput = useRef<HTMLInputElement>(null);
  const controls = useRef(new Map<string, HTMLElement>());
  const pendingFocus = useRef<string | null>(null);

  useEffect(() => {
    const key = pendingFocus.current;
    if (key === null) return;
    pendingFocus.current = null;
    controls.current.get(key)?.focus();
  });

  const register = (key: string) => (node: HTMLElement | null) => {
    if (node === null) controls.current.delete(key);
    else controls.current.set(key, node);
  };

  const count = images.length;
  const full = count >= maxImages;
  const locked = disabled || uploading;
  const countId = `${id}-count`;
  const hintId = `${id}-hint`;
  const altHintId = `${id}-alt-hint`;
  const noteId = `${id}-full`;

  const appendError = (current: readonly GalleryDraftImage[], url: string): string | null => {
    if (current.some((image) => image.url === url)) return t.productGalleryField.duplicate;
    return current.length >= maxImages ? t.productGalleryField.full({ max: maxImages }) : null;
  };

  const append = (url: string) => {
    onChange((current) => {
      const rejection = appendError(current, url);
      if (rejection !== null) return { appendFeedback: { severity: 'error', text: rejection } };
      const next = [...current, { url, alt: '' }];
      return {
        images: next,
        appendFeedback: { severity: 'success', text: t.productGalleryField.added({ count: next.length, max: maxImages }) },
      };
    });
  };

  const selectFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    if (appendFeedback !== undefined) onChange(() => ({}));
    if (file.size > maxBytes) {
      setLocalError(t.imageAssets.tooLarge);
      return;
    }
    if (!allowedContentTypes.includes(file.type)) {
      setLocalError(t.imageAssets.invalidType);
      return;
    }
    setLocalError(onUpload(file, append) ? null : t.productGalleryField.fileRejected);
  };

  const addUrl = () => {
    const url = urlDraft.trim();
    if (url === '') return;
    const rejection = isValidUrl(url) ? appendError(images, url) : t.productGalleryField.invalidUrl;
    setLocalError(rejection);
    if (rejection !== null) return;
    append(url);
    setUrlDraft('');
  };

  const onUrlKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    addUrl();
  };

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    const image = images[index];
    if (image === undefined || target < 0 || target >= count) return;
    onChange((current) => ({ images: moveTo(current, index, target) }));
    const atEdge = target === 0 || target === count - 1;
    const action: ItemAction = delta === -1 ? 'earlier' : 'later';
    const opposite: ItemAction = delta === -1 ? 'later' : 'earlier';
    pendingFocus.current = controlKey(image.url, atEdge ? opposite : action);
    setAnnouncement(t.productGalleryField.moved({ position: target + 1, total: count }));
  };

  const remove = (index: number) => {
    const image = images[index];
    if (image === undefined) return;
    onChange((current) => ({ images: current.filter((candidate) => candidate.url !== image.url) }));
    const neighbour = images[index + 1] ?? images[index - 1];
    pendingFocus.current = neighbour === undefined ? ADD_CONTROL : controlKey(neighbour.url, 'remove');
    setLocalError(null);
    setAnnouncement(t.productGalleryField.removed({ count: count - 1, max: maxImages }));
  };

  const editAlt = (index: number, alt: string) => {
    onChange((current) => ({ images: current.map((image, position) => (position === index ? { ...image, alt } : image)) }));
  };

  const markFailed = (url: string) => {
    setFailed((previous) => (previous.has(url) ? previous : new Set(previous).add(url)));
  };

  const visibleError = localError ?? (appendFeedback?.severity === 'error' ? appendFeedback.text : null);

  return (
    <FormControl component="fieldset" fullWidth error={error !== null} aria-describedby={hintId} data-testid={testId}>
      <FormLabel component="legend" sx={{ p: 0, paddingInlineEnd: '5rem' }}>{t.productGalleryField.label}</FormLabel>
      <Typography id={countId} variant="body2" color="text.secondary" data-testid={`${testId}-count`} sx={{ position: 'absolute', insetInlineEnd: 0, top: '0.125rem' }}>
        {t.productGalleryField.count({ count, max: maxImages })}
      </Typography>
      <FormHelperText id={hintId} sx={{ mx: 0 }}>{t.productGalleryField.hint}</FormHelperText>
      <Stack useFlexGap spacing="0.75rem" sx={{ mt: '0.5rem' }}>
        {count === 0 ? (
          <Typography variant="body2" color="text.secondary" data-testid={`${testId}-empty`}>
            {t.productGalleryField.empty}
          </Typography>
        ) : (
          <ProductGalleryEditorList aria-label={t.productGalleryField.label}>
            {images.map((image, index) => {
              const position = index + 1;
              const altId = `${id}-alt-${String(position)}`;
              return (
                <ProductGalleryEditorItem key={image.url} data-testid={`${testId}-item`}>
                  <ProductGalleryEditorThumb>
                    {failed.has(image.url) ? <ImagePlaceholderIcon /> : (
                      <img
                        src={image.url}
                        alt={image.alt.trim() === '' ? t.productGalleryField.thumbnailAlt({ position }) : image.alt.trim()}
                        width={160}
                        height={90}
                        loading="lazy"
                        decoding="async"
                        onError={() => markFailed(image.url)}
                      />
                    )}
                  </ProductGalleryEditorThumb>
                  <Stack useFlexGap spacing="0.5rem" sx={{ minWidth: 0 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', columnGap: '0.5rem' }}>
                      <ProductGalleryEditorPosition component="span">
                        {t.productGalleryField.itemLabel({ position })}
                      </ProductGalleryEditorPosition>
                      <Stack direction="row" useFlexGap spacing="0.25rem" sx={{ flexShrink: 0 }}>
                        <IconButton
                          ref={register(controlKey(image.url, 'earlier'))}
                          size="small"
                          disabled={locked || index === 0}
                          onClick={() => move(index, -1)}
                          aria-label={t.productGalleryField.moveEarlier({ position })}
                          data-testid={`${testId}-move-earlier`}
                        >
                          <ArrowIcon direction="up" />
                        </IconButton>
                        <IconButton
                          ref={register(controlKey(image.url, 'later'))}
                          size="small"
                          disabled={locked || index === count - 1}
                          onClick={() => move(index, 1)}
                          aria-label={t.productGalleryField.moveLater({ position })}
                          data-testid={`${testId}-move-later`}
                        >
                          <ArrowIcon direction="down" />
                        </IconButton>
                        <IconButton
                          ref={register(controlKey(image.url, 'remove'))}
                          size="small"
                          color="error"
                          disabled={locked}
                          onClick={() => remove(index)}
                          aria-label={t.productGalleryField.remove({ position })}
                          data-testid={`${testId}-remove`}
                        >
                          <RemoveIcon />
                        </IconButton>
                      </Stack>
                    </Box>
                    <TextField
                      id={altId}
                      size="small"
                      fullWidth
                      label={t.productGalleryField.altFor({ position })}
                      value={image.alt}
                      disabled={disabled}
                      onChange={(event) => editAlt(index, event.target.value)}
                      slotProps={{ htmlInput: { maxLength: altMaxLength, 'aria-describedby': altHintId, 'data-testid': `${testId}-alt` } }}
                    />
                  </Stack>
                </ProductGalleryEditorItem>
              );
            })}
          </ProductGalleryEditorList>
        )}
        {count === 0 ? null : (
          <FormHelperText id={altHintId} sx={{ mx: 0, mt: 0 }}>{t.productGalleryField.altHint}</FormHelperText>
        )}
        <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap sx={{ gap: '0.75rem', alignItems: { xs: 'stretch', sm: 'flex-start' } }}>
          <Button
            ref={register(ADD_CONTROL)}
            type="button"
            variant="outlined"
            disabled={locked || full}
            onClick={() => fileInput.current?.click()}
            aria-describedby={full ? `${countId} ${noteId}` : countId}
            sx={{ flexShrink: 0 }}
            data-testid={`${testId}-upload`}
          >
            {uploading ? t.imageAssets.uploading : t.productGalleryField.upload}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept={accept}
            disabled={locked || full}
            hidden
            onChange={selectFile}
            data-testid={`${testId}-file-input`}
          />
          <TextField
            id={`${id}-url`}
            size="small"
            fullWidth
            label={t.productGalleryField.urlLabel}
            placeholder="https://…"
            value={urlDraft}
            disabled={locked || full}
            onChange={(event) => {
              setLocalError(null);
              if (appendFeedback?.severity === 'error') onChange(() => ({}));
              setUrlDraft(event.target.value);
            }}
            onKeyDown={onUrlKeyDown}
            slotProps={{ htmlInput: { inputMode: 'url', 'data-testid': `${testId}-url` } }}
          />
          <Button
            type="button"
            variant="outlined"
            disabled={locked || full || urlDraft.trim() === ''}
            onClick={addUrl}
            sx={{ flexShrink: 0 }}
            data-testid={`${testId}-add-url`}
          >
            {t.productGalleryField.addUrl}
          </Button>
        </Stack>
        {full ? (
          <Typography id={noteId} variant="body2" color="text.secondary" data-testid={`${testId}-full`}>
            {t.productGalleryField.full({ max: maxImages })}
          </Typography>
        ) : null}
        {visibleError === null ? null : <Alert severity="error" data-testid={`${testId}-local-error`}>{visibleError}</Alert>}
        {storageMissing ? (
          <Alert severity="info">
            {t.imageAssets.storageMissing}{' '}
            <Link href="/panel/integrations#storage">{t.imageAssets.storageLink}</Link>
          </Alert>
        ) : null}
        {uploadError === null ? null : <Alert severity="error" data-testid={`${testId}-upload-error`}>{uploadError}</Alert>}
        {error === null ? null : <Alert severity="error" data-testid={`${testId}-error`}>{error}</Alert>}
      </Stack>
      <VisuallyHidden role="status">{appendFeedback?.severity === 'success' ? appendFeedback.text : announcement}</VisuallyHidden>
    </FormControl>
  );
};
