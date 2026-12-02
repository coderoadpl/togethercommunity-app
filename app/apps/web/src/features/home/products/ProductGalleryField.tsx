import { useMutation } from '@tanstack/react-query';

import {
  IMAGE_ASSET_MAX_BYTES,
  imageAssetContentTypesFor,
  imageAssetUploadInputSchema,
  PRODUCT_IMAGE_ALT_MAX_LENGTH,
  PRODUCT_IMAGES_MAX,
  productCoverUrlSchema,
} from '#core/domain/index.js';

import { actions } from '../../../api.js';
import {
  ProductGalleryEditor,
  type GalleryAppendFeedback,
  type GalleryDraftImage,
  type GalleryUpdate,
} from '../../../components/ui/ProductGalleryEditor.js';
import { errorCodeOf, localizePanelError, useTranslations } from '../../../i18n/index.js';

const allowedContentTypes = imageAssetContentTypesFor('product-image');

const isValidImageUrl = (url: string): boolean => productCoverUrlSchema.safeParse(url).success;

export const ProductGalleryField = ({ images, onChange, appendFeedback, error, disabled = false }: {
  images: readonly GalleryDraftImage[];
  onChange: (update: GalleryUpdate) => void;
  appendFeedback: GalleryAppendFeedback | undefined;
  error: string | null;
  disabled?: boolean;
}) => {
  const t = useTranslations();
  const upload = useMutation(actions.uploadProductImage);
  const storageMissing = upload.isError && errorCodeOf(upload.error) === 'integration_not_configured';

  return (
    <ProductGalleryEditor
      id="product-gallery"
      testId="product-gallery"
      images={images}
      onChange={onChange}
      appendFeedback={appendFeedback}
      maxImages={PRODUCT_IMAGES_MAX}
      altMaxLength={PRODUCT_IMAGE_ALT_MAX_LENGTH}
      accept={allowedContentTypes.join(',')}
      allowedContentTypes={allowedContentTypes}
      maxBytes={IMAGE_ASSET_MAX_BYTES}
      isValidUrl={isValidImageUrl}
      uploading={upload.isPending}
      storageMissing={storageMissing}
      uploadError={upload.isError && !storageMissing ? localizePanelError(upload.error, t) : null}
      error={error}
      disabled={disabled}
      onUpload={(file, onUploaded) => {
        upload.reset();
        const input = imageAssetUploadInputSchema.safeParse({
          kind: 'product-image',
          fileName: file.name,
          contentType: file.type,
          sizeBytes: file.size,
        });
        if (!input.success) return false;
        upload.mutate({ ...input.data, body: file }, { onSuccess: ({ url }) => onUploaded(url) });
        return true;
      }}
    />
  );
};
