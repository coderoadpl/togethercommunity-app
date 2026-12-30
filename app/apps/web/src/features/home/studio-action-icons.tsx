import { OutlineIcon } from '../../theme.js';

const ACTION_ICON_PATHS = {
  layers: 'M12 3 2 8l10 5 10-5-10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
  box: 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8M7.5 5.5l9 5',
  send: 'm22 2-7 20-4-9-9-4 20-7ZM22 2 11 13',
  document: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h6',
  flag: 'M4 22V3M4 3c5-4 11 4 16 0v12c-5 4-11-4-16 0',
  bulb: 'M9 18h6M9 21h6M8 14a6 6 0 1 1 8 0c-1 1-1 2-1 4H9c0-2 0-3-1-4Z',
  campaign: 'M3 10h4l10-6v16L7 14H3zM7 14l2 7H5l-2-7M21 9v6',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  personAdd: 'M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM3 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 4 1.5M19 15v6M16 18h6',
  chevronRight: 'm9 6 6 6-6 6',
  chevronDown: 'm6 9 6 6 6-6',
  shield: 'M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6zM8 12l3 3 5-6',
  plus: 'M12 5v14M5 12h14',
  openExternal: 'M14 3h7v7M21 3 10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5',
  upload: 'M12 16V3M7 8l5-5 5 5M3 15v6h18v-6',
  filter: 'M3 5h18M6 12h12M9 19h6',
  coins: 'M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM9 6v6M7 8h4M7 10h4M15 9a6 6 0 1 1-6 6',
  receipt: 'M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6M9 16h4',
  refresh: 'M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 3l1 3M4 12l1 3a8 8 0 0 0 13 3',
} as const;

type ActionIconName = keyof typeof ACTION_ICON_PATHS;

export const ActionGlyph = ({ name }: { name: ActionIconName }) => (
  <svg viewBox="0 0 24 24" aria-hidden focusable="false" style={{ fill: 'none' }} stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d={ACTION_ICON_PATHS[name]} /></svg>
);

export const ActionIcon = ({ name }: { name: ActionIconName }) => (
  <OutlineIcon aria-hidden viewBox="0 0 24 24"><path d={ACTION_ICON_PATHS[name]} /></OutlineIcon>
);
