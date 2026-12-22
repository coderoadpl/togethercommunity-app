import { OutlineIcon } from '../../theme.js';

const outlineIcon = (path: string) => {
  const Icon = () => (
    <OutlineIcon aria-hidden viewBox="0 0 24 24">
      <path d={path} />
    </OutlineIcon>
  );
  return Icon;
};

export const StudioSearchIcon = outlineIcon('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.3-4.3');

export const studioNavIcons = {
  dashboard: outlineIcon('M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z'),
  products: outlineIcon('M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8'),
  sales: outlineIcon('M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6M9 16h4'),
  courses: outlineIcon('M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5zM5 19.5A1.5 1.5 0 0 0 6.5 21H19'),
  members: outlineIcon('M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20v-1.5A4.5 4.5 0 0 1 7.5 14h3a4.5 4.5 0 0 1 4.5 4.5V20M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.2a4.5 4.5 0 0 1 3 4.3V20'),
  spaces: outlineIcon('M4 5h16v11H9l-5 4z'),
  marketingCampaigns: outlineIcon('M3 11v2a1 1 0 0 0 1 1h3l6 4V6L7 10H4a1 1 0 0 0-1 1zM17 8a5 5 0 0 1 0 8M20 5a9 9 0 0 1 0 14'),
  integrations: outlineIcon('M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5'),
  settings: outlineIcon('M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4'),
};
