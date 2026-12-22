import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Box, Button, Chip, Typography } from '@mui/material';

import { PanelListSection } from '../components/layout/PanelListSection.js';
import { PanelPage } from '../components/layout/PanelPage.js';
import { FilterChips } from '../components/ui/FilterChips.js';
import { ListCover, ListRow } from '../components/ui/ListRow.js';
import { RowActionsMenu } from '../features/home/RowActionsMenu.js';
import { SearchField } from '../components/ui/SearchField.js';
import { PublishedStatus } from '../theme.js';

const meta = {
  title: 'Composites/Panel list page',
  component: PanelPage,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <Box sx={{ p: '1.5rem' }}>
        <Story />
      </Box>
    ),
  ],
} satisfies Meta<typeof PanelPage>;

export default meta;
type Story = StoryObj<typeof meta>;

type StatusFilter = 'all' | 'published' | 'draft';

const products = [
  { title: 'Together Course 101', published: true, access: 3, created: 'June 2, 2026' },
  { title: 'Advanced package with a long title that wraps on narrow screens', published: false, access: 5, created: 'June 18, 2026' },
  { title: 'Mentoring 1:1', published: true, access: 1, created: 'June 30, 2026' },
];

const filterOptions = (counts: boolean) =>
  (['all', 'published', 'draft'] as const).map((value) => ({
    value,
    label: value === 'all' ? 'All' : value === 'published' ? 'Published' : 'Drafts',
    ...(counts
      ? {
          count:
            value === 'all'
              ? products.length
              : products.filter((product) => product.published === (value === 'published')).length,
        }
      : {}),
  }));

const useProductToolbar = (counts: boolean) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');
  return {
    search: (
      <SearchField
        fullWidth
        value={query}
        onChange={setQuery}
        label="Search product"
        placeholder="Search product…"
        testId="story-product-search"
      />
    ),
    filters: <FilterChips label="Status filter" options={filterOptions(counts)} value={filter} onChange={setFilter} />,
    actions: <Button variant="contained">+ Add</Button>,
  };
};

const ProductList = () => {
  const toolbar = useProductToolbar(true);
  return (
    <PanelListSection toolbar={toolbar} isEmpty={false} empty={null}>
      {products.map((product) => (
        <ListRow
          key={product.title}
          cover={<ListCover src={null} name={product.title} />}
          title={product.title}
          secondary={`${product.access} access items · ${product.created}`}
          status={product.published ? <PublishedStatus>Published</PublishedStatus> : <Chip size="small" variant="outlined" label="Draft" />}
          actions={
            <>
              <Button size="small" variant="text">
                Manage
              </Button>
              <RowActionsMenu
                label={`More: ${product.title}`}
                actions={[
                  product.published ? { label: 'Unpublish', onSelect: () => undefined } : null,
                  product.published ? null : { label: 'Delete draft', destructive: true, onSelect: () => undefined },
                ]}
              />
            </>
          }
        />
      ))}
    </PanelListSection>
  );
};

const EmptyProductList = () => {
  const toolbar = useProductToolbar(false);
  return (
    <PanelListSection
      toolbar={toolbar}
      isEmpty
      empty={<Typography variant="body1">No products yet. Add the first one to start selling.</Typography>}
    />
  );
};

export const Products: Story = {
  name: 'Product list',
  args: {
    title: 'Products',
    description: 'Offers, checkout links and the access they grant.',
    children: <ProductList />,
  },
};

export const Empty: Story = {
  name: 'Empty list keeps the toolbar',
  args: {
    title: 'Products',
    children: <EmptyProductList />,
  },
};
