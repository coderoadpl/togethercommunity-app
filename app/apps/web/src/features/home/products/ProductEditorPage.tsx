import { DownloadCopyLookup } from '../downloads/DownloadCopies.js';
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { EditorSaveBar } from '../courses/EditorSaveBar.js';
import { useEditorNavigation } from '../use-unsaved-changes.js';
import {
  Alert,
  Box,
  Button,
  Chip,
  FormControl,
  FormHelperText,
  FormLabel,
  MenuItem,
  OutlinedInput,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
  TextField,
} from '@mui/material';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { DeleteProductDraftAction } from './DeleteProductDraftAction.js';

import {
  DEFAULT_PARCEL_TEMPLATE,
  PRODUCT_IMAGE_ALT_MAX_LENGTH,
  PRODUCT_IMAGES_MAX,
  priceMajorSchema,
  productImagesSchema,
  productSalesChannelSchema,
  productVisibilitySchema,
  productVatRateSchema,
  SUPPORTED_CURRENCIES,
  supportedCurrencySchema,
  type PriceKind,
  type Product,
  type ProductPrice,
  type ProductDownloadAssetMetadata,
  type ProductImage,
  type ProductSalesChannel,
  type ProductVisibility,
  type SupportedCurrency,
} from '#core/domain/index.js';

import { DeliveryMethodField } from './DeliveryMethodField.js';
import { ParcelTemplateField } from './ParcelTemplateField.js';
import { ProductComplianceFields, ProductVariantFields, complianceDraftFrom, complianceFromDraft, type ComplianceFailure } from './ProductComplianceFields.js';
import { ProductPersonalizationFields, personalizationDraftFrom, personalizationFromDraft } from './ProductPersonalizationFields.js';
import { ProductGalleryField } from './ProductGalleryField.js';

import { actions } from '../../../api.js';
import { PanelPage, ResponsiveTable, SectionCard, StatusView } from '../../../components/layout/index.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { CopyField } from '../../../components/ui/CopyField.js';
import { HtmlEditor } from '../../../components/ui/HtmlEditor.js';
import type { GalleryAppendFeedback } from '../../../components/ui/ProductGalleryEditor.js';
import { errorDetailsOf, localizePanelError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDate, formatFileSize, formatPrice } from '../../../lib/format.js';
import { fieldErrorEntries } from '../../../lib/validation-details.js';
import { PanelBackLink, PanelTextLink } from '../PanelBackLink.js';
import { ImageAssetField } from '../ImageAssetField.js';
import { ProductAccessEditor } from './ProductAccessEditor.js';
import { ProductStockSection } from './ProductStockSection.js';
import { TestPurchaseButton } from './TestPurchaseButton.js';

type GalleryIssue = { path: readonly PropertyKey[]; code: string };

const EMPTY_GALLERY: readonly ProductImage[] = [];

const galleryIssueMessage = (issues: readonly GalleryIssue[], t: ReturnType<typeof useTranslations>): string => {
  const [issue] = issues;
  if (issue === undefined) return t.productGalleryField.invalid;
  const [index, field] = issue.path;
  if (typeof index !== 'number') return issue.code === 'too_big' ? t.productGalleryField.full({ max: PRODUCT_IMAGES_MAX }) : t.productGalleryField.invalid;
  const position = index + 1;
  if (field === 'url') return issue.code === 'custom' ? t.productGalleryField.duplicate : t.productGalleryField.invalidUrlAt({ position });
  if (field === 'alt') return t.productGalleryField.altTooLong({ position, max: PRODUCT_IMAGE_ALT_MAX_LENGTH });
  return t.productGalleryField.invalid;
};

const sameImages = (left: readonly ProductImage[], right: readonly ProductImage[]): boolean =>
  left.length === right.length && left.every((image, index) => image.url === right[index]?.url && image.alt === right[index]?.alt);

type ProductEditorProps = { product: Product; productsDataUpdatedAt: number };

const ProductDetailsSection = ({ product, productsDataUpdatedAt, children }: ProductEditorProps & { children: (accessEditor: ReactNode) => ReactNode }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [visibilityDraft, setVisibilityDraft] = useState<ProductVisibility | null>(null);
  const [salesChannelDraft, setSalesChannelDraft] = useState<ProductSalesChannel | null>(null);
  const [title, setTitle] = useState(product.title);
  const [description, setDescription] = useState(product.description);
  const [coverUrl, setCoverUrl] = useState(product.coverUrl ?? '');
  const [vatRate, setVatRate] = useState(product.vatRate);
  const [vatExemptionBasis, setVatExemptionBasis] = useState(product.vatExemptionBasis ?? '');
  const [deliveryMethod, setDeliveryMethod] = useState(product.deliveryMethod);
  const [parcelTemplate, setParcelTemplate] = useState(product.parcelTemplate ?? DEFAULT_PARCEL_TEMPLATE);
  const [compliance, setCompliance] = useState(complianceDraftFrom(product.compliance));
  const [complianceFailing, setComplianceFailing] = useState<ComplianceFailure>([]);
  const [variant, setVariant] = useState({ group: product.variantGroup ?? '', label: product.variantLabel ?? '', position: product.variantPosition == null ? '' : String(product.variantPosition) });
  const [personalization, setPersonalization] = useState(personalizationDraftFrom(product.personalization));
  const [personalizationTouched, setPersonalizationTouched] = useState(false);
  const latestPersonalization = useRef(personalization);
  useLayoutEffect(() => { latestPersonalization.current = personalization; }, [personalization]);
  const [personalizationInvalid, setPersonalizationInvalid] = useState(false);
  const [confirmedGallery, setConfirmedGallery] = useState<{
    images: readonly ProductImage[];
    dataUpdatedAt: number;
  } | null>(null);
  const usesConfirmedGallery = confirmedGallery !== null && productsDataUpdatedAt <= confirmedGallery.dataUpdatedAt;
  if (confirmedGallery !== null && !usesConfirmedGallery) setConfirmedGallery(null);
  const storedImages = usesConfirmedGallery ? confirmedGallery.images : product.images ?? EMPTY_GALLERY;
  const latestStoredImages = useRef(storedImages);
  useLayoutEffect(() => {
    latestStoredImages.current = storedImages;
  }, [storedImages]);
  const [{ imagesDraft, appendFeedback }, setGallery] = useState<{
    imagesDraft: ProductImage[] | null;
    appendFeedback: GalleryAppendFeedback | undefined;
  }>({ imagesDraft: null, appendFeedback: undefined });
  const [galleryIssue, setGalleryIssue] = useState<string | null>(null);
  const galleryUploading = useIsMutating({ mutationKey: actions.uploadProductImage.mutationKey }) > 0;
  const draft = { title, description, coverUrl, vatRate, vatExemptionBasis, deliveryMethod, parcelTemplate, compliance, variant, personalization, visibility: visibilityDraft ?? product.visibility, salesChannel: salesChannelDraft ?? product.salesChannel };
  const [savedDraft, setSavedDraft] = useState(draft);
  const [consents, setConsents] = useState(product.checkoutConsentDefinitionIds ?? []);
  const [savedConsents, setSavedConsents] = useState(consents);
  const [partial, setPartial] = useState<string | undefined>();
  const [accessError, setAccessError] = useState<string | undefined>();
  const detailsDirty = JSON.stringify({ ...draft, visibility: visibilityDraft ?? savedDraft.visibility, salesChannel: salesChannelDraft ?? savedDraft.salesChannel }) !== JSON.stringify(savedDraft) || (imagesDraft !== null && !sameImages(imagesDraft, storedImages));
  const consentsDirty = JSON.stringify(consents) !== JSON.stringify(savedConsents);
  const [accessDraft, setAccessDraft] = useState<Product['accessItems'] | null>(null);
  const [accessPending, setAccessPending] = useState(false);
  const accessItems = accessDraft ?? product.accessItems;
  const accessDirty = JSON.stringify(accessItems) !== JSON.stringify(product.accessItems);
  const dirty = detailsDirty || consentsDirty || galleryUploading || accessDirty;
  const consentSave = useMutation({
    ...actions.updateProductAccessItems,
    onSuccess: async (_data, variables) => {
      if (variables.checkoutConsentDefinitionIds !== undefined) setSavedConsents(variables.checkoutConsentDefinitionIds);
      await queryClient.invalidateQueries(actions.productsInvalidates());
    },
  });
  const prices = useQuery(actions.productPrices(product.id));
  const spaces = useQuery(actions.staffSpaces);
  const assets = useQuery({ ...actions.productDownloadAssets(product.id), enabled: product.type === 'digital_download' });
  const routing = useQuery(actions.tenantRouting);
  const publish = useMutation({ ...actions.publishProduct, onSuccess: async () => { await queryClient.invalidateQueries(actions.productsInvalidates()); await queryClient.invalidateQueries(actions.publicOfferInvalidates()); } });
  const unpublish = useMutation({ ...actions.unpublishProduct, onSuccess: async () => { await queryClient.invalidateQueries(actions.productsInvalidates()); await queryClient.invalidateQueries(actions.publicOfferInvalidates()); } });
  const [publishConfirm, setPublishConfirm] = useState(false);
  const [unpublishConfirm, setUnpublishConfirm] = useState(false);
  const save = useMutation({
    ...actions.updateProduct,
    onSuccess: async ({ product: savedProduct }, { images }) => {
      if (images !== undefined) {
        const dataUpdatedAt = queryClient.getQueryState(actions.products.queryKey)?.dataUpdatedAt ?? productsDataUpdatedAt;
        setConfirmedGallery({ images: savedProduct.images ?? EMPTY_GALLERY, dataUpdatedAt });
      }
      await Promise.all([
        queryClient.invalidateQueries(actions.productsInvalidates()),
        queryClient.invalidateQueries(actions.publicOfferInvalidates()),
      ]);
    },
  });

  const saveAll = async (): Promise<boolean> => {
    if (galleryUploading || title.trim().length === 0 || save.isPending || consentSave.isPending || accessPending) return false;
    setPartial(undefined);
    setAccessError(undefined);
    consentSave.reset();
    const parsedImages = productImagesSchema.safeParse(imagesDraft ?? storedImages);
    setGalleryIssue(parsedImages.success ? null : galleryIssueMessage(parsedImages.error.issues, t));
    const parsedCompliance = complianceFromDraft(compliance);
    setComplianceFailing(parsedCompliance.ok ? [] : parsedCompliance.failing);
    const parsedPersonalization = personalizationTouched && product.type !== 'membership' ? personalizationFromDraft(personalization) : null;
    setPersonalizationInvalid(parsedPersonalization?.ok === false);
    if (!parsedCompliance.ok || parsedPersonalization?.ok === false || !parsedImages.success) return false;
    const images = imagesDraft !== null && !sameImages(parsedImages.data, storedImages) ? parsedImages.data : undefined;
    const total = Number(detailsDirty) + Number(consentsDirty || accessDirty);
    let done = 0;
    if (detailsDirty) {
      try {
        await save.mutateAsync({
      id: product.id,
      title: title.trim(),
      ...(visibilityDraft === null ? {} : { visibility: visibilityDraft }),
      ...(salesChannelDraft === null ? {} : { salesChannel: salesChannelDraft }),
      vatRate,
      vatExemptionBasis: vatRate === 'exempt' ? vatExemptionBasis : null,
      ...(product.type === 'physical' ? {
        deliveryMethod,
        parcelTemplate,
        compliance: parsedCompliance.value,
        variantGroup: variant.group.trim() === '' ? null : variant.group.trim(),
        variantLabel: variant.label.trim() === '' ? null : variant.label.trim(),
        variantPosition: variant.position.trim() === '' ? null : Number(variant.position),
      } : {}),
      ...(parsedPersonalization?.ok === true ? { personalization: parsedPersonalization.value } : {}),
      description,
      coverUrl: coverUrl.trim() === '' ? null : coverUrl.trim(),
      ...(images === undefined ? {} : { images }),
        });
        if (JSON.stringify(latestPersonalization.current) === JSON.stringify(personalization)) setPersonalizationTouched(false);
        setVisibilityDraft((current) => current === visibilityDraft ? null : current);
        setSalesChannelDraft((current) => current === salesChannelDraft ? null : current);
        setTitle((current) => current === title ? title.trim() : current);
        setCoverUrl((current) => current === coverUrl ? coverUrl.trim() : current);
        setSavedDraft({ ...draft, title: title.trim(), coverUrl: coverUrl.trim() });
        setGallery((current) => current.imagesDraft !== null && imagesDraft !== null && sameImages(current.imagesDraft, imagesDraft) ? { ...current, imagesDraft: null } : current);
        done += 1;
      } catch { setPartial(t.studioEditor.partial({ done, total, section: t.products.detailsHeading })); return false; }
    }
    if (consentsDirty || accessDirty) {
      try {
        const latestProduct = queryClient.getQueryData<{ products: Product[] }>(actions.products.queryKey)?.products.find((entry) => entry.id === product.id) ?? product;
        await consentSave.mutateAsync({ id: product.id, accessItems: accessDirty ? accessItems : latestProduct.accessItems, ...(consentsDirty ? { checkoutConsentDefinitionIds: consents } : {}) });
        setAccessDraft((current) => JSON.stringify(current) === JSON.stringify(accessItems) ? null : current);
      } catch {
        const message = t.studioEditor.partial({ done, total, section: accessDirty ? t.access.heading : t.products.checkoutConsentsHeading });
        setPartial(message);
        if (accessDirty) setAccessError(message);
        return false;
      }
    }
    return true;
  };
  const discard = () => {
    setTitle(savedDraft.title); setDescription(savedDraft.description); setCoverUrl(savedDraft.coverUrl);
    setVatRate(savedDraft.vatRate); setVatExemptionBasis(savedDraft.vatExemptionBasis);
    setDeliveryMethod(savedDraft.deliveryMethod); setParcelTemplate(savedDraft.parcelTemplate);
    setCompliance(savedDraft.compliance); setVariant(savedDraft.variant); setPersonalization(savedDraft.personalization);
    setVisibilityDraft(null); setSalesChannelDraft(null);
    setGallery({ imagesDraft: null, appendFeedback: undefined }); setConsents(savedConsents); setAccessDraft(null);
    setPersonalizationInvalid(false); setComplianceFailing([]); setGalleryIssue(null); setPartial(undefined); setAccessError(undefined);
    consentSave.reset();
  };
  const navigation = useEditorNavigation({ dirty, pending: save.isPending || consentSave.isPending || accessPending, save: saveAll, discard });
  const spaceCount = spaces.data?.spaces.filter((space) => space.visibility === 'product' && space.productIds.includes(product.id)).length ?? 0;
  const readyFiles = assets.data?.assets.filter((asset) => asset.status === 'ready' && !asset.supersededAt).length ?? 0;
  const hasDelivery = product.type === 'physical' || product.accessItems.length > 0 || spaceCount > 0 || readyFiles > 0;
  const activePrice = prices.data?.prices.find((price) => price.active && !price.imported);
  const blockers = product.published ? [] : [
    ...(!hasDelivery ? [spaces.isPending || (product.type === 'digital_download' && assets.isPending) ? t.products.publishCheckingDelivery : spaces.isError || (product.type === 'digital_download' && assets.isError) ? t.studioEditor.deliveryUnknown : t.products.publishNeedsDelivery] : []),
    ...(prices.isPending ? [t.products.publishCheckingPrice] : prices.isError ? [t.products.publishPriceUnavailable] : activePrice === undefined ? [t.products.publishNeedsActivePrice] : []),
  ];

  const resetFeedback = () => {
    if (save.isSuccess || save.isError) save.reset();
  };
  const serverGalleryIssue = save.isError && fieldErrorEntries(errorDetailsOf(save.error)).some(([field]) => field === 'images')
    ? t.productGalleryField.serverInvalid
    : null;

  return <>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 760px) minmax(344px, 1fr)' }, gap: 3, alignItems: 'start' }}>
    <Stack spacing={2} sx={{ maxWidth: 760, minWidth: 0 }}>
    <SectionCard title={t.studioEditor.basics} onSubmit={(event) => { event.preventDefault(); void saveAll(); }} data-testid="product-details-section">
      <FormControl fullWidth>
        <FormLabel htmlFor="product-title">{t.products.titleLabel}</FormLabel>
        <OutlinedInput
          id="product-title"
          value={title}
          required
          onChange={(event) => {
            resetFeedback();
            setTitle(event.target.value);
          }}
        />
      </FormControl>
      <FormControl fullWidth>
        <FormLabel htmlFor="product-slug">{t.products.slugLabel}</FormLabel>
        <OutlinedInput
          id="product-slug"
          value={product.slug}
          readOnly
          inputProps={{ 'aria-describedby': 'product-slug-helper' }}
        />
        <FormHelperText id="product-slug-helper">{t.products.slugImmutableHint}</FormHelperText>
      </FormControl>
    </SectionCard>
    <SectionCard title={t.studioEditor.sales}>
      <FormControl fullWidth>
        <FormLabel id="product-visibility-label">{t.products.visibilityLabel}</FormLabel>
        <Select
          labelId="product-visibility-label"
          value={visibilityDraft ?? product.visibility}
          inputProps={{ 'aria-describedby': 'product-visibility-helper' }}
          onChange={(event) => {
            resetFeedback();
            setVisibilityDraft(productVisibilitySchema.parse(event.target.value));
          }}
        >
          <MenuItem value="listed">{t.products.listed}</MenuItem>
          <MenuItem value="unlisted">{t.products.unlisted}</MenuItem>
        </Select>
        <FormHelperText id="product-visibility-helper">{t.products.visibilityHelper}</FormHelperText>
      </FormControl>
      {product.type === 'membership' ? null : (
        <FormControl fullWidth>
          <FormLabel id="product-sales-channel-label">{t.products.salesChannelLabel}</FormLabel>
          <Select
            labelId="product-sales-channel-label"
            value={salesChannelDraft ?? product.salesChannel}
            inputProps={{ 'aria-describedby': 'product-sales-channel-helper' }}
            onChange={(event) => {
              resetFeedback();
              setSalesChannelDraft(productSalesChannelSchema.parse(event.target.value));
            }}
          >
            <MenuItem value="any">{t.products.salesChannelAny}</MenuItem>
            <MenuItem value="sales_links_only">{t.products.salesChannelSalesLinksOnly}</MenuItem>
          </Select>
          <FormHelperText id="product-sales-channel-helper">{t.products.salesChannelHelper}</FormHelperText>
        </FormControl>
      )}
    </SectionCard>
    <SectionCard title={t.studioEditor.priceVat}>
      <TextField select label={t.salesLinks.vatRate} value={vatRate ?? ''} onChange={(event) => { resetFeedback(); setVatRate(event.target.value === '' ? null : productVatRateSchema.parse(event.target.value === 'exempt' ? 'exempt' : Number(event.target.value))); }}>
        <MenuItem value="">{t.salesLinks.vatDefault}</MenuItem>
        {[5, 8, 23].map((rate) => <MenuItem key={rate} value={rate}>{rate}%</MenuItem>)}
        <MenuItem value="exempt">{t.salesLinks.exempt}</MenuItem>
      </TextField>
      {vatRate === 'exempt' ? <TextField label={t.salesLinks.exemptionBasis} value={vatExemptionBasis} required onChange={(event) => { resetFeedback(); setVatExemptionBasis(event.target.value); }} /> : null}
    </SectionCard>
    <SectionCard title={t.common.description}>
      <HtmlEditor
        id="product-description"
        value={description}
        onChange={(value) => {
          resetFeedback();
          setDescription(value);
        }}
        fieldLabel={t.common.description}
      />
      <ImageAssetField
        id="product-cover-url"
        label={t.products.coverUrlLabel}
        hint={t.products.coverUrlHint}
        value={coverUrl}
        onChange={(value) => {
          resetFeedback();
          setCoverUrl(value);
        }}
        kind="product-cover"
        testId="product-cover"
      />
    </SectionCard>
    <SectionCard title={t.productGalleryField.label}>
      <ProductGalleryField
        images={imagesDraft ?? storedImages}
        appendFeedback={appendFeedback}
        error={galleryIssue ?? serverGalleryIssue}
        onChange={(update) => {
          resetFeedback();
          setGalleryIssue(null);
          setGallery((current) => {
            const next = update(current.imagesDraft ?? latestStoredImages.current);
            const draft = next.images ?? current.imagesDraft;
            const undone = !save.isPending && draft !== null && sameImages(draft, latestStoredImages.current);
            return { imagesDraft: undone ? null : draft, appendFeedback: next.appendFeedback };
          });
        }}
      />
    </SectionCard>
    {product.type === 'physical' ? (
      <SectionCard title={t.studioEditor.gives}>
        <DeliveryMethodField value={deliveryMethod} onChange={(value) => { resetFeedback(); setDeliveryMethod(value); }} />
        {deliveryMethod === 'shipping' ? <ParcelTemplateField value={parcelTemplate} onChange={(value) => { resetFeedback(); setParcelTemplate(value); }} /> : null}
        <ProductVariantFields group={variant.group} label={variant.label} position={variant.position} onChange={(value) => { resetFeedback(); setVariant(value); }} />
        <ProductComplianceFields value={compliance} failing={complianceFailing} onChange={(value) => { resetFeedback(); setComplianceFailing([]); setCompliance(value); }} />
      </SectionCard>
    ) : null}
    {product.type === 'membership' ? null : (
      <SectionCard title={t.personalization.heading}>
        <ProductPersonalizationFields
          value={personalization}
          invalid={personalizationInvalid}
          onChange={(value) => { resetFeedback(); setPersonalizationInvalid(false); setPersonalizationTouched(true); setPersonalization(value); }}
        />
      </SectionCard>
    )}
    {save.isSuccess ? <Alert severity="success">{t.products.detailsSaved}</Alert> : null}
    {save.isError ? <Alert severity="error">{localizePanelError(save.error, t)}</Alert> : null}
    {children(<><ProductAccessEditor product={product} items={accessItems} onItemsChange={setAccessDraft} onPendingChange={setAccessPending} />{accessError ? <Alert severity="error">{accessError} {localizePanelError(consentSave.error, t)}</Alert> : null}</>)}
    <CheckoutConsentsSection selected={consents} onChange={setConsents} error={accessError ? null : consentSave.error} />
    </Stack>
    <Stack spacing={2} sx={{ position: { lg: 'sticky' }, top: 68, minWidth: 0 }}>
      <SectionCard title={t.studioEditor.preview}>
        {coverUrl.trim() ? <Box component="img" src={coverUrl} alt="" sx={{ width: '100%', maxHeight: 240, objectFit: 'cover' }} /> : null}
        <Typography variant="h6">{title}</Typography>
        <Chip size="small" label={product.published ? t.products.published : t.products.draft} />
        <Typography variant="body2">{product.accessItems.length} {t.products.accessItemNoun({ count: product.accessItems.length })} · {t.studioEditor.spaces}: {spaceCount} · {t.studioEditor.readyFiles}: {readyFiles}</Typography>
        {product.type === 'membership' ? <Alert severity="info">{t.studioEditor.subscriptionChannel}</Alert> : null}
      </SectionCard>
      <SectionCard title={t.studioEditor.next}>
        {blockers.map((reason) => <Alert key={reason} severity="warning">{reason}</Alert>)}
        {dirty ? <Typography>{t.studioEditor.saveFirst}</Typography> : null}
        {product.published ? <Button color="warning" disabled={dirty || unpublish.isPending} onClick={() => setUnpublishConfirm(true)}>{t.products.unpublish}</Button> : <Button variant="contained" disabled={dirty || blockers.length > 0 || publish.isPending} onClick={() => setPublishConfirm(true)}>{t.products.publish}</Button>}
        {product.published ? product.salesChannel === 'sales_links_only' ? <PanelTextLink to="/panel/products/sales-links" search={{ new: 1, product: product.id }}>{t.studioEditor.createSalesLink}</PanelTextLink> : <CopyField label={t.studioEditor.share} value={`${routing.data?.routing.canonicalOrigin ?? window.location.origin}/checkout/${encodeURIComponent(product.id)}`} /> : null}
        {product.published && product.salesChannel !== 'sales_links_only' ? <TestPurchaseButton productId={product.id} disabled={dirty} /> : null}
        {publish.isError || unpublish.isError ? <Alert severity="error">{localizePanelError(publish.error ?? unpublish.error, t)}</Alert> : null}
      </SectionCard>
    </Stack>
    </Box>
    <EditorSaveBar dirty={dirty || galleryUploading} pending={save.isPending || consentSave.isPending || accessPending} disabled={galleryUploading || title.trim().length === 0} message={partial} onSave={() => void saveAll()} onDiscard={discard} />
    {navigation.dialog}
    <ConfirmDialog open={publishConfirm} title={t.products.publishConfirmTitle} body={t.products.publishConfirmIntro} cancelLabel={t.common.cancel} confirmLabel={t.products.publish} pending={publish.isPending} onClose={() => setPublishConfirm(false)} onConfirm={() => publish.mutate({ id: product.id }, { onSuccess: () => setPublishConfirm(false) })} />
    <ConfirmDialog open={unpublishConfirm} title={t.products.unpublishConfirmTitle} body={t.products.unpublishConfirmBody} cancelLabel={t.common.cancel} confirmLabel={t.products.unpublish} pending={unpublish.isPending} onClose={() => setUnpublishConfirm(false)} onConfirm={() => unpublish.mutate({ id: product.id }, { onSuccess: () => setUnpublishConfirm(false) })} />
  </>;
};

const PriceRow = ({ price, onDeactivate }: { price: ProductPrice; onDeactivate: (price: ProductPrice) => void }) => {
  const t = useTranslations();
  const { language } = useLanguage();

  return (
    <TableRow data-testid="price-row">
      <TableCell>{price.kind === 'one_time' ? t.products.oneTime : t.products.recurring}</TableCell>
      <TableCell>
        {price.interval === null ? '—' : price.imported === true ? t.products.importedPeriod({ interval: price.interval, count: price.intervalCount ?? 1 }) : price.interval === 'month' ? t.products.month : t.products.year}
      </TableCell>
      <TableCell>{formatPrice(price.amountCents, price.currency, language)}</TableCell>
      <TableCell>{price.currency}</TableCell>
      <TableCell>
        <Chip
          size="small"
          color={price.active ? 'success' : 'default'}
          variant={price.active ? 'filled' : 'outlined'}
          label={price.imported === true ? t.products.importedPrice : price.active ? t.products.active : t.products.inactive}
        />
      </TableCell>
      <TableCell align="right">
        {price.active ? (
          <Button size="small" color="error" onClick={() => onDeactivate(price)}>
            {t.products.deactivate}
          </Button>
        ) : null}
      </TableCell>
    </TableRow>
  );
};

const PricesSection = ({ product }: { product: Product }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const prices = useQuery(actions.productPrices(product.id));
  const [kind, setKind] = useState<PriceKind>(product.type === 'membership' ? 'recurring' : 'one_time');
  const [interval, setInterval] = useState<'month' | 'year'>('month');
  const [amount, setAmount] = useState('');
  const parsedProductCurrency = supportedCurrencySchema.safeParse(product.currency);
  const [currency, setCurrency] = useState<SupportedCurrency>(parsedProductCurrency.success ? parsedProductCurrency.data : 'PLN');
  const [amountError, setAmountError] = useState(false);
  const [deactivating, setDeactivating] = useState<ProductPrice | null>(null);
  const oneTimePrices = (prices.data?.prices ?? []).filter((price) => price.active && !price.imported && price.kind === 'one_time');
  const duplicateCurrencyPrices = new Set(oneTimePrices.map((price) => price.currency)).size < oneTimePrices.length;

  const createPrice = useMutation({
    ...actions.createProductPrice,
    onSuccess: async () => {
      setAmount('');
      await queryClient.invalidateQueries(actions.productPricesInvalidates(product.id));
    },
  });
  const deactivatePrice = useMutation({
    ...actions.deactivateProductPrice,
    onSuccess: async () => {
      setDeactivating(null);
      await queryClient.invalidateQueries(actions.productPricesInvalidates(product.id));
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = priceMajorSchema.safeParse(amount);
    if (!parsed.success) {
      setAmountError(true);
      return;
    }
    setAmountError(false);
    createPrice.mutate({
      productId: product.id,
      kind,
      ...(kind === 'recurring' ? { interval } : {}),
      amountCents: parsed.data,
      currency,
    });
  };

  return (
    <>
      <SectionCard
        title={t.products.pricesHeading}
        description={product.type === 'membership'
          ? t.products.membershipPricesDescription
          : t.products.pricesDescription}
        onSubmit={submit}
        actions={
          <Button type="submit" variant="contained" disabled={createPrice.isPending}>
            {createPrice.isPending ? t.products.creatingPrice : t.products.addPrice}
          </Button>
        }
        data-testid="prices-section"
      >
        <Stack spacing={1} sx={{ mb: 2 }}>
          <Typography variant="body2">{t.products.multiCurrencyPricesDescription}</Typography>
          {duplicateCurrencyPrices ? <Alert severity="warning">{t.products.duplicateCurrencyPriceWarning}</Alert> : null}
          <Typography variant="body2">{t.products.invoiceCurrencyLimitation}</Typography>
          <Typography variant="body2">{t.products.deliveryFeeCurrencyLimitation}</Typography>
        </Stack>
        {prices.isPending ? (
          <StatusView state={{ kind: 'loading', label: t.products.loading }} surface={false} />
        ) : prices.isError ? (
          <StatusView state={{ kind: 'error', message: localizePanelError(prices.error, t), retry: { label: t.common.retry, onRetry: () => void prices.refetch() } }} surface={false} />
        ) : prices.data.prices.length === 0 ? (
          <Typography>{t.products.pricesEmpty}</Typography>
        ) : (
          <ResponsiveTable>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>{t.products.kindLabel}</TableCell>
                  <TableCell>{t.products.intervalLabel}</TableCell>
                  <TableCell>{t.sales.amount}</TableCell>
                  <TableCell>{t.products.currencyLabel}</TableCell>
                  <TableCell>{t.sales.status}</TableCell>
                  <TableCell align="right">
                    <Box
                      component="span"
                      sx={{
                        position: 'absolute',
                        width: 1,
                        height: 1,
                        overflow: 'hidden',
                        clip: 'rect(0 0 0 0)',
                      }}
                    >
                      {t.products.actionsLabel}
                    </Box>
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {prices.data.prices.map((price) => (
                  <PriceRow key={price.id} price={price} onDeactivate={setDeactivating} />
                ))}
              </TableBody>
            </Table>
          </ResponsiveTable>
        )}

        <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="1rem">
          <FormControl fullWidth>
            <FormLabel htmlFor="price-kind">{t.products.kindLabel}</FormLabel>
            <Select
              id="price-kind"
              value={kind}
              disabled={product.type === 'membership'}
              onChange={(event) => setKind(event.target.value === 'recurring' ? 'recurring' : 'one_time')}
              inputProps={{ 'aria-label': t.products.kindLabel }}
            >
              <MenuItem value="one_time">{t.products.oneTime}</MenuItem>
              <MenuItem value="recurring">{t.products.recurring}</MenuItem>
            </Select>
          </FormControl>
          {kind === 'recurring' ? (
            <FormControl fullWidth>
              <FormLabel htmlFor="price-interval">{t.products.intervalLabel}</FormLabel>
              <Select
                id="price-interval"
                value={interval}
                onChange={(event) => setInterval(event.target.value === 'year' ? 'year' : 'month')}
                inputProps={{ 'aria-label': t.products.intervalLabel }}
              >
                <MenuItem value="month">{t.products.month}</MenuItem>
                <MenuItem value="year">{t.products.year}</MenuItem>
              </Select>
            </FormControl>
          ) : null}
          <FormControl fullWidth error={amountError}>
            <FormLabel htmlFor="price-amount">{t.products.priceLabel}</FormLabel>
            <OutlinedInput
              id="price-amount"
              value={amount}
              onChange={(event) => {
                setAmountError(false);
                setAmount(event.target.value);
              }}
              inputProps={{ inputMode: 'decimal' }}
              required
            />
            <FormHelperText>{amountError ? t.products.priceInvalid : t.products.priceHelper}</FormHelperText>
          </FormControl>
          <FormControl fullWidth>
            <FormLabel htmlFor="price-currency">{t.products.currencyLabel}</FormLabel>
            <Select
              id="price-currency"
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
              inputProps={{ 'aria-label': t.products.currencyLabel }}
            >
              {SUPPORTED_CURRENCIES.map((code) => <MenuItem key={code} value={code}>{code}</MenuItem>)}
            </Select>
          </FormControl>
        </Stack>
        {createPrice.isError ? <Alert severity="error">{localizePanelError(createPrice.error, t)}</Alert> : null}
        {deactivatePrice.isError ? <Alert severity="error">{localizePanelError(deactivatePrice.error, t)}</Alert> : null}
      </SectionCard>

      <ConfirmDialog
        open={deactivating !== null}
        title={t.products.deactivateTitle}
        body={t.products.deactivateBody}
        cancelLabel={t.common.cancel}
        confirmLabel={deactivatePrice.isPending ? t.products.deactivating : t.products.deactivateConfirm}
        pending={deactivatePrice.isPending}
        onClose={() => setDeactivating(null)}
        onConfirm={() => {
          if (deactivating !== null) deactivatePrice.mutate({ id: deactivating.id });
        }}
      />
    </>
  );
};

const CheckoutConsentsSection = ({ selected, onChange, error }: { selected: string[]; onChange: (value: string[]) => void; error: unknown }) => {
  const t = useTranslations();
  const definitions = useQuery(actions.marketingConsents);
  const activeDefinitions = (definitions.data?.definitions ?? []).filter((definition) =>
    definition.kind === 'optional_marketing' && definition.status === 'active');

  return (
    <SectionCard
      title={t.products.checkoutConsentsHeading}
      description={t.products.checkoutConsentsDescription}
    >
      <FormControl fullWidth>
        <FormLabel id="product-checkout-consents-label">{t.products.checkoutConsentsLabel}</FormLabel>
        <Select
          multiple
          labelId="product-checkout-consents-label"
          value={selected}
          disabled={definitions.isPending}
          onChange={(event) => onChange(
            typeof event.target.value === 'string' ? event.target.value.split(',') : event.target.value,
          )}
          renderValue={(ids) => ids.length === 0
            ? t.products.checkoutConsentsNone
            : ids.map((id) => activeDefinitions.find((definition) => definition.id === id)?.key ?? id).join(', ')}
        >
          {activeDefinitions.map((definition) => (
            <MenuItem key={definition.id} value={definition.id}>{definition.key}</MenuItem>
          ))}
        </Select>
      </FormControl>
      {definitions.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(definitions.error, t), retry: { label: t.common.retry, onRetry: () => void definitions.refetch() } }} /> : null}
      {error ? <Alert severity="error">{localizePanelError(error, t)}</Alert> : null}
    </SectionCard>
  );
};

const DownloadAssetsSection = ({ productId }: { productId: string }) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const queryClient = useQueryClient();
  const [deletingAsset, setDeletingAsset] = useState<{ id: string; fileName: string } | null>(null);
  const [replacesAssetId, setReplacesAssetId] = useState<string | undefined>();
  const [versionNote, setVersionNote] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const assets = useQuery(actions.productDownloadAssets(productId));
  const refresh = async () => {
    await queryClient.invalidateQueries(actions.productDownloadAssetsInvalidates(productId));
  };
  const upload = useMutation({
    ...actions.uploadProductDownload,
    onSuccess: async () => {
      setReplacesAssetId(undefined);
      setVersionNote('');
      await refresh();
    },
  });
  const remove = useMutation({
    ...actions.deleteProductDownload,
    onSuccess: async () => {
      setDeletingAsset(null);
      await refresh();
    },
  });
  const selectFile = (file: File | undefined) => {
    if (file === undefined) return;
    upload.mutate({
      productId,
      fileName: file.name,
      contentType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      body: file,
      replacesAssetId,
      versionNote,
    });
  };
  const lineages = new Map<string, ProductDownloadAssetMetadata[]>();
  for (const asset of [...(assets.data?.assets ?? [])].sort((a, b) => b.versionNumber - a.versionNumber)) {
    const key = asset.status === 'pending' ? asset.id : asset.lineageId;
    const versions = lineages.get(key) ?? [];
    versions.push(asset);
    lineages.set(key, versions);
  }
  const assetRow = (asset: ProductDownloadAssetMetadata, personalisationMaxBytes: number | null) => (
    <Stack key={asset.id} spacing="0.5rem" sx={{ py: 1 }}>
      <Typography>{asset.fileName}</Typography>
      <Typography variant="body2" color="text.secondary">
        {t.products.fileVersion({ number: asset.versionNumber })}
        {' · '}{formatFileSize(asset.sizeBytes, language)}{' · '}{formatDate(asset.createdAt, language)}
      </Typography>
      {asset.personalisationSizeExceeded && personalisationMaxBytes !== null ? (
        <Typography variant="body2" color="text.secondary">
          {t.products.downloadNoCopyIdentifier({
            limit: formatFileSize(personalisationMaxBytes, language),
          })}
        </Typography>
      ) : null}
      {asset.versionNote ? <Typography variant="body2">{asset.versionNote}</Typography> : null}
      <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
        <Chip size="small" color={asset.status === 'ready' ? 'success' : 'warning'} variant="outlined"
          label={asset.status === 'ready' ? t.products.downloadStatusReady : t.products.downloadStatusPending} />
        {asset.status === 'ready' ? (
          <Button size="small" disabled={upload.isPending} onClick={() => {
            setReplacesAssetId(asset.id);
            fileInput.current?.click();
          }}>{t.products.uploadNewVersion}</Button>
        ) : null}
        <Button size="small" color="error" aria-label={t.products.deleteDownload({ name: asset.fileName })}
          disabled={remove.isPending} onClick={() => setDeletingAsset({ id: asset.id, fileName: asset.fileName })}>
          {asset.supersededAt ? t.products.deleteVersion : t.common.remove}
        </Button>
      </Stack>
    </Stack>
  );

  return (
    <SectionCard
      title={t.products.downloadsHeading}
      description={t.products.downloadsDescription}
      data-testid="product-download-assets"
    >
      {assets.isPending ? (
        <StatusView state={{ kind: 'loading', label: t.common.loading }} surface={false} />
      ) : assets.isError ? (
        <StatusView surface={false} state={{ kind: 'error', message: localizePanelError(assets.error, t), retry: { label: t.common.retry, onRetry: () => void assets.refetch() } }} />
      ) : assets.data.assets.length === 0 ? (
        <Typography variant="body2" color="text.secondary" data-testid="product-download-assets-empty">
          {t.products.downloadsEmpty}
        </Typography>
      ) : (
        <Stack spacing="1rem">
          {[...lineages.entries()].map(([lineageId, versions]) => (
            <Box key={lineageId}>
              {versions[0] ? assetRow(versions[0], assets.data.personalisationMaxBytes) : null}
              {versions.length > 1 ? (
                <Box component="details">
                  <Typography component="summary" sx={{ cursor: 'pointer' }}>{t.products.previousVersions}</Typography>
                  {versions.slice(1).map((asset) => assetRow(asset, assets.data.personalisationMaxBytes))}
                </Box>
              ) : null}
            </Box>
          ))}
        </Stack>
      )}
      <TextField label={t.products.versionNote} value={versionNote} disabled={upload.isPending}
        onChange={(event) => setVersionNote(event.target.value)} slotProps={{ htmlInput: { maxLength: 500 } }} fullWidth />
      <Box>
        <Button variant="outlined" disabled={upload.isPending} onClick={() => {
          setReplacesAssetId(undefined);
          fileInput.current?.click();
        }}>
          {upload.isPending ? t.products.uploadingDownload : t.products.uploadDownload}
        </Button>
        <input ref={fileInput} hidden type="file" aria-label={t.products.downloadFileInput}
          onChange={(event) => {
            selectFile(event.target.files?.[0]);
            event.target.value = '';
          }} />
      </Box>
      {upload.isError ? <Alert severity="error">{localizePanelError(upload.error, t)}</Alert> : null}
      {remove.isError ? <Alert severity="error">{localizePanelError(remove.error, t)}</Alert> : null}
      {deletingAsset ? (
        <ConfirmDialog
          open
          title={t.products.deleteDownloadConfirmTitle}
          body={<Typography variant="body1">{t.products.deleteDownloadConfirmBody({ name: deletingAsset.fileName })}</Typography>}
          confirmLabel={t.products.deleteDownloadConfirm}
          cancelLabel={t.common.cancel}
          pending={remove.isPending}
          onClose={() => setDeletingAsset(null)}
          onConfirm={() => remove.mutate({ productId, assetId: deletingAsset.id })}
          confirmTestId="product-download-delete-confirm"
        />
      ) : null}
    </SectionCard>
  );
};

export const ProductEditorPage = ({ product, productsDataUpdatedAt }: ProductEditorProps) => {
  const t = useTranslations();
  const navigate = useNavigate();

  return (
    <PanelPage
      width="wide"
      title={product.title}
      backTo={<PanelBackLink to="/panel/products">{t.products.allProducts}</PanelBackLink>}
    >
      <ProductDetailsSection key={product.id} product={product} productsDataUpdatedAt={productsDataUpdatedAt}>{(accessEditor) => <>
      <Box id="prices" sx={{ scrollMarginTop: '1rem' }}>
        <PricesSection product={product} />
      </Box>
      {product.type === 'physical' ? <ProductStockSection productId={product.id} /> : null}
      {product.type === 'digital_download' ? <><DownloadAssetsSection productId={product.id} /><DownloadCopyLookup productId={product.id} /></> : null}
      {product.type === 'physical' ? null : <SectionCard title={t.studioEditor.gives}>
        {accessEditor}
      </SectionCard>}
      {product.published ? null : <SectionCard title={t.studioEditor.danger}><DeleteProductDraftAction product={product} onDeleted={() => void navigate({ to: '/panel/products' })} /></SectionCard>}
      </>}</ProductDetailsSection>
    </PanelPage>
  );
};
