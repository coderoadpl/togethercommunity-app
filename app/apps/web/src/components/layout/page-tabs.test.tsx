import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PageTabsProvider } from './page-tabs.js';
import { PanelPage } from './PanelPage.js';

const tabs = <nav aria-label="Section tabs">Tabs</nav>;

describe('PageTabsProvider', () => {
  it('renders the tabs on top when no page claims them', () => {
    render(
      <PageTabsProvider tabs={tabs}>
        <p>Custom page</p>
      </PageTabsProvider>,
    );

    expect(screen.getByRole('navigation', { name: 'Section tabs' })).toBeInTheDocument();
  });

  it('moves the tabs under the page title once, also with a nested page', () => {
    render(
      <PageTabsProvider tabs={tabs}>
        <PanelPage title="Products" description="Your workspace offer">
          <PanelPage title="Nested">
            <p>Product list</p>
          </PanelPage>
        </PanelPage>
      </PageTabsProvider>,
    );

    const nav = screen.getAllByRole('navigation', { name: 'Section tabs' });
    expect(nav).toHaveLength(1);
    const [tabsNode] = nav;
    const title = screen.getByRole('heading', { level: 1, name: 'Products' });
    const description = screen.getByText('Your workspace offer');
    expect(title.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabsNode !== undefined && description.compareDocumentPosition(tabsNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabsNode !== undefined && tabsNode.compareDocumentPosition(screen.getByText('Product list')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders a page without a provider and without tabs', () => {
    render(<PanelPage title="Settings"><p>Body</p></PanelPage>);

    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByText('Body')).toBeInTheDocument();
  });
});
