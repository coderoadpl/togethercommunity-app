import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Box } from '@mui/material';

import { IMAGE_ASSET_MAX_BYTES, imageAssetContentTypesFor, PRODUCT_IMAGE_ALT_MAX_LENGTH, PRODUCT_IMAGES_MAX } from '#core/domain/index.js';

import { ProductGalleryEditor, type GalleryAppendFeedback, type GalleryDraftImage, type ProductGalleryEditorProps } from '../components/ui/ProductGalleryEditor.js';
import { withAccountPreview } from './page-decorators.js';

const asset = (name: string) => `/api/public/assets/product-gallery/${name}.svg`;
const threeImages: GalleryDraftImage[] = [
  { url: asset('stand-front'), alt: 'The stand seen from the front' },
  { url: asset('stand-side'), alt: '' },
  { url: asset('stand-desk'), alt: 'The stand on a desk with a laptop' },
];
const names = ['stand-front', 'stand-side', 'stand-detail', 'stand-desk', 'stand-portrait'];
const twelveImages: GalleryDraftImage[] = Array.from({ length: PRODUCT_IMAGES_MAX }, (_, index) => ({
  url: `${asset(names[index % names.length] ?? 'stand-front')}?v=${String(index)}`,
  alt: index % 3 === 0 ? '' : `Photo ${String(index + 1)} of the stand`,
}));
const contentTypes = imageAssetContentTypesFor('product-image');

const StatefulGallery = ({ images: initialImages, ...props }: ProductGalleryEditorProps) => {
  const [{ images, appendFeedback }, setGallery] = useState<{
    images: readonly GalleryDraftImage[];
    appendFeedback: GalleryAppendFeedback | undefined;
  }>({ images: initialImages, appendFeedback: undefined });
  return (
    <Box sx={{ maxWidth: '40rem' }}>
      <ProductGalleryEditor
        {...props}
        images={images}
        appendFeedback={appendFeedback}
        onChange={(update) => setGallery((current) => {
          const next = update(current.images);
          return { images: next.images ?? current.images, appendFeedback: next.appendFeedback };
        })}
      />
    </Box>
  );
};

const meta = {
  title: 'Forms/ProductGalleryEditor',
  component: ProductGalleryEditor,
  decorators: [withAccountPreview],
  render: (args) => <StatefulGallery {...args} />,
  parameters: { locale: 'en' },
  args: {
    id: 'story-gallery',
    testId: 'story-gallery',
    images: threeImages,
    onChange: () => undefined,
    maxImages: PRODUCT_IMAGES_MAX,
    altMaxLength: PRODUCT_IMAGE_ALT_MAX_LENGTH,
    accept: contentTypes.join(','),
    allowedContentTypes: contentTypes,
    maxBytes: IMAGE_ASSET_MAX_BYTES,
    isValidUrl: (url) => /^(https?:\/\/|\/\S)/u.test(url),
    onUpload: (file, onUploaded): boolean => {
      onUploaded(`${asset('stand-detail')}?file=${encodeURIComponent(file.name)}`);
      return true;
    },
  },
} satisfies Meta<typeof ProductGalleryEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

const dark = (story: Story): Story => ({ ...story, parameters: { ...story.parameters, colorScheme: 'dark' } });

export const Empty: Story = { args: { images: [] } };
export const EmptyDark: Story = dark(Empty);
export const ThreeImages: Story = {};
export const ThreeImagesDark: Story = dark(ThreeImages);
export const ThreeImagesPolish: Story = { parameters: { locale: 'pl' } };
export const ThreeImagesMobile: Story = { globals: { viewport: { value: 'mobile-375' } } };
export const Full: Story = { args: { images: twelveImages } };
export const FullMobile: Story = { args: { images: twelveImages }, globals: { viewport: { value: 'mobile-375' } } };
export const Uploading: Story = { args: { uploading: true } };
export const UploadError: Story = { args: { uploadError: 'The upload failed. Try again in a moment.', onUpload: () => false } };
export const StorageMissing: Story = { args: { images: [], storageMissing: true, onUpload: () => false } };
export const ValidationError: Story = { args: { error: 'Image 2 has an invalid address. Remove it and add it again.' } };
