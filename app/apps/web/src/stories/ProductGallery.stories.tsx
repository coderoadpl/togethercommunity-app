import type { Meta, StoryObj } from '@storybook/react-vite';
import { Box } from '@mui/material';
import { userEvent, within } from 'storybook/test';

import { ProductGallery, ProductGalleryThumb } from '../components/ui/ProductGallery.js';
import { withAccountPreview } from './page-decorators.js';

const asset = (name: string) => `/api/public/assets/product-gallery/${name}.svg`;
const cover = asset('stand-front');
const fiveImages = [
  { url: asset('stand-side'), alt: 'The stand seen from the side' },
  { url: asset('stand-detail'), alt: '' },
  { url: asset('stand-desk'), alt: 'The stand on a desk with a laptop' },
  { url: asset('stand-portrait'), alt: 'The stand holding a cookbook upright' },
  { url: '/api/public/assets/product-cover/field-guide.webp', alt: 'The printed field guide that ships with the stand' },
];
const longAlt = 'A close-up of the oak joint at the base of the stand, showing the hand-finished edge, the engraved maker mark and the felt pads that keep it from scratching the desk surface underneath';

const meta = {
  title: 'Shop/ProductGallery',
  component: ProductGallery,
  decorators: [
    (Story) => <Box sx={{ maxWidth: '36rem' }}><Story /></Box>,
    withAccountPreview,
  ],
  parameters: { locale: 'en' },
  args: { coverUrl: cover, images: fiveImages, title: 'Printed desk stand', frame: 'standalone' },
} satisfies Meta<typeof ProductGallery>;

export default meta;
type Story = StoryObj<typeof meta>;

const dark = (story: Story): Story => ({ ...story, parameters: { ...story.parameters, colorScheme: 'dark' } });
const openFirstThumbnail: Story['play'] = async ({ canvasElement }) => {
  const [thumbnail] = within(canvasElement).getAllByTestId('product-gallery-thumbnail');
  if (thumbnail !== undefined) await userEvent.click(thumbnail);
};

export const NoGalleryImages: Story = { args: { images: [] } };
export const NoGalleryImagesDark: Story = dark(NoGalleryImages);
export const OneGalleryImage: Story = { args: { coverUrl: null, images: fiveImages.slice(0, 1) } };
export const OneGalleryImageDark: Story = dark(OneGalleryImage);
export const FiveGalleryImages: Story = {};
export const FiveGalleryImagesDark: Story = dark(FiveGalleryImages);
export const FiveGalleryImagesPolish: Story = { parameters: { locale: 'pl' } };
export const FiveGalleryImagesMobile: Story = { globals: { viewport: { value: 'mobile-375' } } };
export const LongAltText: Story = {
  args: { images: [{ url: asset('stand-detail'), alt: longAlt }, ...fiveImages.slice(0, 2)] },
  play: openFirstThumbnail,
};
export const LongAltTextDark: Story = dark(LongAltText);
export const ViewerOpen: Story = { play: openFirstThumbnail };
export const ViewerOpenDark: Story = dark(ViewerOpen);
export const ViewerOpenMobile: Story = { globals: { viewport: { value: 'mobile-375' } }, play: openFirstThumbnail };
export const BrokenImageHidden: Story = {
  args: { images: [{ url: '/api/public/assets/product-gallery/missing.svg', alt: 'A photo that fails to load' }, ...fiveImages.slice(0, 2)] },
};
export const CompactThumbnail: Story = {
  render: (args) => (
    <Box sx={{ width: '4.5rem' }}>
      <ProductGalleryThumb coverUrl={args.coverUrl} images={args.images} title={args.title} />
    </Box>
  ),
};
export const CompactThumbnailDark: Story = dark(CompactThumbnail);
