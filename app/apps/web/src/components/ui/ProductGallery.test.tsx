import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { en } from '../../i18n/en.js';
import { Cover } from './Cover.js';
import { ProductGallery, ProductGalleryThumb } from './ProductGallery.js';

const COVER = 'https://cdn.test/cover.jpg';
const images = [
  { url: 'https://cdn.test/side.jpg', alt: 'The stand from the side' },
  { url: 'https://cdn.test/back.jpg', alt: '' },
  { url: 'https://cdn.test/detail.jpg', alt: 'A close-up of the joint' },
];
const title = 'Printed desk stand';

const viewer = () => screen.getByRole('dialog', { name: en.productGallery.viewerLabel({ title }) });
const viewerImage = () => within(viewer()).getByTestId('product-gallery-viewer-image');

describe('ProductGallery', () => {
  it('renders the primary image and a lazy thumbnail button for each further image', () => {
    render(<ProductGallery coverUrl={COVER} images={images} title={title} testId="cover" />);

    const primary = screen.getByTestId('cover');
    expect(primary).toHaveAttribute('src', COVER);
    expect(primary).toHaveAttribute('loading', 'eager');
    expect(screen.getByRole('button', { name: en.productGallery.enlarge({ position: 1, total: 4, alt: en.productGallery.imageAlt({ title, position: 1 }) }) })).toContainElement(primary);

    const thumbnails = screen.getAllByTestId('product-gallery-thumbnail');
    expect(thumbnails).toHaveLength(3);
    expect(thumbnails[0]).toHaveAccessibleName(en.productGallery.thumbnail({ position: 2, total: 4, alt: 'The stand from the side' }));
    expect(thumbnails[1]).toHaveAccessibleName(en.productGallery.thumbnail({ position: 3, total: 4, alt: en.productGallery.imageAlt({ title, position: 3 }) }));
    for (const thumbnail of thumbnails) {
      const image = within(thumbnail).getByRole('presentation');
      expect(image).toHaveAttribute('loading', 'lazy');
      expect(image).toHaveAttribute('decoding', 'async');
    }
  });

  it('makes the first gallery image primary when the product has no cover', () => {
    render(<ProductGallery coverUrl={null} images={images} title={title} testId="cover" />);

    expect(screen.getByTestId('cover')).toHaveAttribute('src', images[0]?.url);
    expect(screen.getByTestId('cover')).toHaveAttribute('alt', 'The stand from the side');
    expect(screen.getAllByTestId('product-gallery-thumbnail')).toHaveLength(2);
  });

  it('opens the viewer from a thumbnail, navigates with buttons and arrow keys, and announces the position', async () => {
    const user = userEvent.setup();
    render(<ProductGallery coverUrl={COVER} images={images} title={title} />);

    await user.click(screen.getAllByTestId('product-gallery-thumbnail')[0] ?? document.body);

    expect(viewerImage()).toHaveAttribute('src', images[0]?.url);
    expect(within(viewer()).getByText('The stand from the side').tagName).toBe('FIGCAPTION');
    const position = within(viewer()).getByTestId('product-gallery-position');
    expect(position).toHaveAttribute('aria-live', 'polite');
    expect(position).toHaveTextContent(en.productGallery.position({ position: 2, total: 4 }));

    await user.click(within(viewer()).getByRole('button', { name: en.productGallery.next }));
    expect(viewerImage()).toHaveAttribute('src', images[1]?.url);
    expect(viewerImage()).toHaveAttribute('alt', en.productGallery.imageAlt({ title, position: 3 }));
    expect(viewer().querySelector('figcaption')).toBeNull();

    await user.keyboard('{ArrowRight}');
    expect(viewerImage()).toHaveAttribute('src', images[2]?.url);
    await user.keyboard('{ArrowRight}');
    expect(viewerImage()).toHaveAttribute('src', COVER);
    expect(position).toHaveTextContent(en.productGallery.position({ position: 1, total: 4 }));

    await user.keyboard('{ArrowLeft}');
    expect(viewerImage()).toHaveAttribute('src', images[2]?.url);
    await user.click(within(viewer()).getByRole('button', { name: en.productGallery.previous }));
    expect(viewerImage()).toHaveAttribute('src', images[1]?.url);
  });

  it('closes on Escape and returns focus to the image that opened it', async () => {
    const user = userEvent.setup();
    render(<ProductGallery coverUrl={COVER} images={images} title={title} />);
    const trigger = screen.getAllByTestId('product-gallery-thumbnail')[1] ?? document.body;

    await user.click(trigger);
    expect(viewer()).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it('closes from the close button', async () => {
    const user = userEvent.setup();
    render(<ProductGallery coverUrl={COVER} images={images} title={title} testId="cover" />);

    await user.click(screen.getByTestId('cover'));
    expect(viewerImage()).toHaveAttribute('src', COVER);
    await user.click(within(viewer()).getByRole('button', { name: en.productGallery.close }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('restores focus to a trigger clicked without prior focus and retains the slide during exit', async () => {
    render(<ProductGallery coverUrl={COVER} images={images} title={title} />);
    const trigger = screen.getAllByTestId('product-gallery-thumbnail')[0];
    if (trigger === undefined) throw new Error('Expected a thumbnail');
    expect(trigger).not.toHaveFocus();

    fireEvent.click(trigger);
    const shown = viewerImage();
    fireEvent.click(within(viewer()).getByRole('button', { name: en.productGallery.close }));

    expect(shown).toBeInTheDocument();
    await waitFor(() => expect(shown).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('keeps the selected URL when an earlier image fails, then picks the next slide when the selected image fails', () => {
    render(<ProductGallery coverUrl={COVER} images={images} title={title} />);
    const [first, second] = screen.getAllByTestId('product-gallery-thumbnail');
    if (first === undefined || second === undefined) throw new Error('Expected two thumbnails');
    const firstImage = within(first).getByRole('presentation');
    const secondImage = within(second).getByRole('presentation');
    fireEvent.click(second);

    fireEvent.error(firstImage);
    expect(viewerImage()).toHaveAttribute('src', images[1]?.url);
    expect(within(viewer()).getByTestId('product-gallery-position')).toHaveTextContent(en.productGallery.position({ position: 2, total: 3 }));

    fireEvent.error(secondImage);
    expect(viewerImage()).toHaveAttribute('src', images[2]?.url);
    fireEvent.error(viewerImage());
    expect(viewerImage()).toHaveAttribute('src', COVER);
  });

  it('restores focus to the primary trigger if the opening thumbnail was removed', async () => {
    render(<ProductGallery coverUrl={COVER} images={images} title={title} />);
    const primary = screen.getByRole('button', { name: en.productGallery.enlarge({ position: 1, total: 4, alt: en.productGallery.imageAlt({ title, position: 1 }) }) });
    const trigger = screen.getAllByTestId('product-gallery-thumbnail')[0];
    if (trigger === undefined) throw new Error('Expected a thumbnail');
    const thumbnail = within(trigger).getByRole('presentation');
    fireEvent.click(trigger);
    fireEvent.error(thumbnail);
    expect(trigger).not.toBeInTheDocument();

    fireEvent.click(within(viewer()).getByRole('button', { name: en.productGallery.close }));
    await waitFor(() => expect(primary).toHaveFocus());
  });

  it('stays closed when the last slide fails and fresh images arrive', async () => {
    const { rerender } = render(<ProductGallery coverUrl={null} images={images.slice(0, 1)} title={title} />);
    fireEvent.click(screen.getByRole('button', { name: en.productGallery.enlarge({ position: 1, total: 1, alt: 'The stand from the side' }) }));
    fireEvent.error(viewerImage());
    rerender(<ProductGallery coverUrl={null} images={images.slice(1)} title={title} />);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getAllByTestId('product-gallery-thumbnail')).toHaveLength(1);
  });

  it.each([
    ['gallery', ProductGallery],
    ['gallery thumbnail', ProductGalleryThumb],
  ] as const)('focuses the %s fallback when the last slide fails while open', async (_name, Gallery) => {
    const { container } = render(<Gallery coverUrl={null} images={images.slice(0, 1)} title={title} />);
    const trigger = within(container).getByRole('button');
    fireEvent.click(trigger);
    const failedImage = viewerImage();

    fireEvent.error(failedImage);

    await waitFor(() => expect(failedImage).not.toBeInTheDocument());
    expect(trigger).not.toBeInTheDocument();
    expect(within(container).getByText(title).closest('[tabindex="-1"]')).toHaveFocus();
  });

  it('uses alt and caption from the gallery entry for the existing cover without adding a duplicate', () => {
    const alt = 'The cover seen from the front';
    render(<ProductGallery coverUrl={COVER} images={[...images, { url: COVER, alt }]} title={title} testId="cover" />);
    expect(screen.getAllByTestId('product-gallery-thumbnail')).toHaveLength(images.length);
    expect(screen.getByTestId('cover')).toHaveAttribute('alt', alt);
    fireEvent.click(screen.getByRole('button', { name: en.productGallery.enlarge({ position: 1, total: 4, alt }) }));

    expect(viewerImage()).toHaveAttribute('src', COVER);
    expect(viewerImage()).toHaveAttribute('alt', alt);
    expect(within(viewer()).getByText(alt).tagName).toBe('FIGCAPTION');
  });

  it.each([
    ['left', -60, 10, images[1]?.url],
    ['right', 60, 10, COVER],
    ['mostly vertically', 60, 100, images[0]?.url],
  ] as const)('navigates only for a horizontal swipe %s', (_direction, dx, dy, url) => {
    render(<ProductGallery coverUrl={COVER} images={images} title={title} />);
    const trigger = screen.getAllByTestId('product-gallery-thumbnail')[0];
    if (trigger === undefined) throw new Error('Expected a thumbnail');
    fireEvent.click(trigger);

    fireEvent.touchStart(viewerImage(), { touches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
    fireEvent.touchEnd(viewerImage(), { touches: [], changedTouches: [{ identifier: 1, clientX: 100 + dx, clientY: 100 + dy }] });
    expect(viewerImage()).toHaveAttribute('src', url);
  });

  it.each([
    ['a two-finger touchstart', fireEvent.touchStart],
    ['a two-finger touchmove', fireEvent.touchMove],
    ['touch cancel', fireEvent.touchCancel],
  ] as const)('does not navigate after %s', (_interruption, interrupt) => {
    render(<ProductGallery coverUrl={COVER} images={images} title={title} />);
    const trigger = screen.getAllByTestId('product-gallery-thumbnail')[0];
    if (trigger === undefined) throw new Error('Expected a thumbnail');
    fireEvent.click(trigger);

    const start = { identifier: 1, clientX: 100, clientY: 100 };
    const second = { identifier: 2, clientX: 20, clientY: 60 };
    fireEvent.touchStart(viewerImage(), { touches: [start] });
    interrupt(viewerImage(), interrupt === fireEvent.touchCancel
      ? { touches: [], changedTouches: [start] }
      : { touches: [start, second] });
    fireEvent.touchEnd(viewerImage(), { touches: [], changedTouches: [{ identifier: 1, clientX: 20, clientY: 100 }] });
    expect(viewerImage()).toHaveAttribute('src', images[0]?.url);
  });

  it('hides a broken thumbnail instead of leaving an empty frame', () => {
    render(<ProductGallery coverUrl={COVER} images={images} title={title} />);

    fireEvent.error(within(screen.getAllByTestId('product-gallery-thumbnail')[0] ?? document.body).getByRole('presentation'));

    const thumbnails = screen.getAllByTestId('product-gallery-thumbnail');
    expect(thumbnails).toHaveLength(2);
    expect(thumbnails[0]).toHaveAccessibleName(en.productGallery.thumbnail({ position: 2, total: 3, alt: en.productGallery.imageAlt({ title, position: 2 }) }));
  });

  it('falls back to the cover monogram when every image fails', () => {
    render(<ProductGallery coverUrl={null} images={images.slice(0, 1)} title={title} testId="cover" fallbackTestId="fallback" />);

    fireEvent.error(screen.getByTestId('cover'));

    expect(screen.queryByTestId('product-gallery')).toBeNull();
    expect(screen.getByTestId('fallback')).toHaveTextContent(title);
  });

  it.each([
    ['with a cover', COVER],
    ['without a cover', null],
  ])('renders the unchanged Cover markup for an empty gallery %s', (_case, coverUrl) => {
    const gallery = render(
      <ProductGallery coverUrl={coverUrl} images={[]} title={title} frame="standalone" whenMissing="omit" testId="cover" fallbackTestId="fallback" />,
    );
    const galleryMarkup = gallery.container.innerHTML;
    gallery.unmount();
    const cover = render(
      <Cover src={coverUrl} title={title} alt={title} frame="standalone" whenMissing="omit" testId="cover" fallbackTestId="fallback" />,
    );

    expect(galleryMarkup).toBe(cover.container.innerHTML);
  });

  it('treats a gallery without images as the plain Cover even when images are absent', () => {
    const { container } = render(<ProductGallery coverUrl={null} title={title} />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe('ProductGalleryThumb', () => {
  it('shows one image with a photo count and opens the viewer at the first image', async () => {
    const user = userEvent.setup();
    render(<ProductGalleryThumb coverUrl={COVER} images={images} title={title} testId="thumb" />);

    const thumb = screen.getByTestId('thumb');
    expect(thumb).toHaveAccessibleName(en.productGallery.openGallery({ title, count: 4 }));
    expect(within(thumb).getByTestId('product-gallery-count')).toHaveTextContent(en.productGallery.morePhotos({ count: 3 }));
    expect(within(thumb).getByRole('presentation')).toHaveAttribute('loading', 'lazy');

    await user.click(thumb);

    expect(viewerImage()).toHaveAttribute('src', COVER);
    expect(within(viewer()).getByTestId('product-gallery-position')).toHaveTextContent(en.productGallery.position({ position: 1, total: 4 }));
  });

  it('shows no count and no navigation for a single image', async () => {
    const user = userEvent.setup();
    render(<ProductGalleryThumb coverUrl={null} images={images.slice(0, 1)} title={title} testId="thumb" />);

    expect(screen.queryByTestId('product-gallery-count')).toBeNull();
    await user.click(screen.getByTestId('thumb'));

    expect(within(viewer()).queryByRole('button', { name: en.productGallery.next })).toBeNull();
    expect(within(viewer()).queryByRole('button', { name: en.productGallery.previous })).toBeNull();
  });
});
