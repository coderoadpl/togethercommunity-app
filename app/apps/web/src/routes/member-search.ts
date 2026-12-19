export const validateAccountSearch = (search: Record<string, unknown>) => ({
  tab: search['tab'] === 'security'
    || search['tab'] === 'notifications'
    || search['tab'] === 'playback'
    ? search['tab']
    : 'profile',
  ...(search['support'] === 'open' ? { support: 'open' as const } : {}),
});
