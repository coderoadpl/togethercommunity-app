import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogContent, DialogTitle, LinearProgress, List, ListItemButton, ListItemIcon, ListItemText, TextField, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { z } from 'zod';

import { actions } from '../../api.js';
import { matchesQuery, useDebouncedValue } from '../../components/ui/SearchField.js';
import { localizePanelError, useTranslations } from '../../i18n/index.js';
import { CommandPaletteResults, CommandPaletteTrigger } from '../../theme.js';
import { usePanelContext } from './panel-context.js';
import { StudioSearchIcon } from './studio-nav-icons.js';
import { CouponsIcon, LessonsIcon, ReportsIcon, ProposalsIcon, MarketingActivityIcon, MarketingSendsIcon, MarketingConsentsIcon, MarketingDocumentsIcon, MarketingLayoutsIcon, MarketingContactsIcon, MarketingListsIcon, MarketingFormsIcon, DashboardIcon } from './panel-icons.js';
import { studioDestinations, studioSubsections } from './studio-navigation.js';

interface Command {
  id: string;
  label: string;
  detail?: string;
  to: string;
  search?: Record<string, number>;
}

const commandIcons = [
  { path: '/panel/lessons', Icon: LessonsIcon },
  { path: '/panel/reports', Icon: ReportsIcon },
  { path: '/panel/proposals', Icon: ProposalsIcon },
  { path: '/panel/sales/coupons', Icon: CouponsIcon },
  { path: '/panel/marketing/activity', Icon: MarketingActivityIcon },
  { path: '/panel/marketing/sends', Icon: MarketingSendsIcon },
  { path: '/panel/marketing/consents', Icon: MarketingConsentsIcon },
  { path: '/panel/marketing/documents', Icon: MarketingDocumentsIcon },
  { path: '/panel/marketing/layouts', Icon: MarketingLayoutsIcon },
  { path: '/panel/marketing/contacts', Icon: MarketingContactsIcon },
  { path: '/panel/marketing/lists', Icon: MarketingListsIcon },
  { path: '/panel/marketing/forms', Icon: MarketingFormsIcon },
  { path: '/panel/marketing/surveys', Icon: MarketingFormsIcon },
];

const CommandIcon = ({ to }: { to: string }) => {
  const Icon = commandIcons.find(({ path }) => to === path || to.startsWith(`${path}/`))?.Icon ?? DashboardIcon;
  return <Icon />;
};

const referenceSchema = z.string().regex(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{22,256})$/i);

const verificationReference = (input: string): string | null => {
  const value = input.trim();
  const pathReference = /(?:^|\/)verify\/([A-Za-z0-9_-]{1,256})(?:[?#].*)?$/.exec(value)?.[1];
  if (pathReference !== undefined) return pathReference;
  const parsed = referenceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

export const CommandPalette = () => {
  const t = useTranslations();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down('sm'));
  const navigate = useNavigate();
  const { tenant } = usePanelContext();
  const trigger = useRef<HTMLButtonElement>(null);
  const navigating = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [grant, setGrant] = useState(false);
  const debounced = useDebouncedValue(query.trim());
  const searching = open && debounced.length >= 2 && debounced.length <= 200;
  const products = useQuery({ ...actions.products, enabled: searching && !grant });
  const courses = useQuery({ ...actions.courses, enabled: searching && !grant });
  const lessons = useQuery({ ...actions.lessons, enabled: searching && !grant });
  const members = useQuery({ ...actions.members, enabled: searching || (open && grant) });
  const orders = useQuery({ ...actions.orders({ search: debounced || undefined, pageSize: 5 }), enabled: searching && !grant });
  const shortcutHint = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K';
  const listId = useId();
  const inputId = useId();

  const close = () => {
    setOpen(false);
    setQuery('');
    setSelectedId(null);
    setGrant(false);
  };

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        navigating.current = false;
        setOpen((current) => !current);
        setQuery('');
        setSelectedId(null);
        setGrant(false);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  const shortcuts: Command[] = [
    { id: 'create-product', label: t.products.create, to: '/panel/products/new' },
    { id: 'create-campaign', label: t.commandPalette.createCampaign, to: '/panel/marketing/campaigns/new' },
    { id: 'verify-order', label: t.orderVerification.title, to: '/panel/orders/verify' },
    { id: 'grant-access', label: t.members.grantProduct, to: '/panel/members' },
    { id: 'create-coupon', label: t.commandPalette.createCoupon, to: '/panel/sales/coupons/new' },
    { id: 'create-sales-link', label: t.salesLinks.create, to: '/panel/products/sales-links', search: { new: 1 } },
    ...(tenant.staffRole === 'owner' ? [{ id: 'create-redirect', label: t.commandPalette.createRedirect, to: '/panel/settings/redirects', search: { new: 1 } }] : []),
    { id: 'redirects', label: t.redirects.title, to: '/panel/settings/redirects' },
    ...(tenant.staffRole === 'owner' ? [{ id: 'proposals', label: t.sections.proposals, to: '/panel/proposals' }] : []),
    ...studioDestinations(t),
    ...Object.values(studioSubsections(t)).flat(),
  ];
  const reference = verificationReference(query);
  const instant = shortcuts.filter(({ label }) => matchesQuery(query, label));
  const resources: Command[] = !searching || debounced !== query.trim() ? [] : [
    ...(products.data?.products ?? []).filter((item) => matchesQuery(debounced, item.title)).slice(0, 5).map((item) => ({ id: `product-${item.id}`, label: item.title, detail: t.sections.products, to: `/panel/products/${encodeURIComponent(item.id)}` })),
    ...(courses.data?.courses ?? []).filter((item) => matchesQuery(debounced, item.name)).slice(0, 5).map((item) => ({ id: `course-${item.id}`, label: item.name, detail: t.sections.courses, to: `/panel/courses/${encodeURIComponent(item.id)}` })),
    ...(lessons.data?.lessons ?? []).filter((item) => matchesQuery(debounced, item.name)).slice(0, 5).map((item) => ({ id: `lesson-${item.id}`, label: item.name, detail: t.sections.lessons, to: `/panel/lessons/${encodeURIComponent(item.id)}` })),
    ...(orders.data?.orders ?? []).map((item) => ({ id: `order-${item.id}`, label: `${item.memberName ?? item.memberEmail} · ${item.productTitle}`, detail: t.sections.sales, to: `/panel/sales/${encodeURIComponent(item.id)}` })),
  ];
  const memberResults: Command[] = (searching || grant) && debounced === query.trim() ? (members.data?.members ?? [])
    .filter((item) => item.deletedAt === null && matchesQuery(debounced, item.displayName, item.email)).slice(0, 8)
    .map((item) => ({ id: `member-${item.id}`, label: item.displayName ?? item.email, detail: item.email, to: `/panel/members/${encodeURIComponent(item.id)}`, ...(grant ? { search: { grant: 1 } } : {}) })) : [];
  const commands = grant ? memberResults : [
    ...(reference === null ? [] : [{ id: 'verify-reference', label: t.orderVerification.title, detail: reference, to: `/panel/orders/verify/${encodeURIComponent(reference)}` }]),
    ...instant,
    ...resources,
    ...memberResults,
  ];
  const selected = Math.max(0, commands.findIndex(({ id }) => id === selectedId));
  const active = commands[selected];
  const queries = grant ? [members] : [products, courses, lessons, members, orders];
  const failed = queries.find((result) => result.isError);
  const loading = queries.some((result) => result.isFetching);

  const choose = (command: Command) => {
    if (command.id === 'grant-access') {
      setGrant(true);
      setQuery('');
      setSelectedId(null);
      return;
    }
    navigating.current = true;
    close();
    void navigate({ to: command.to, ...(command.search === undefined ? {} : { search: command.search }) });
  };

  useEffect(() => {
    if (open && active !== undefined) document.getElementById(`${listId}-${selected}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, listId, selected]);

  return <>
    <CommandPaletteTrigger ref={trigger} onClick={() => { navigating.current = false; setOpen(true); }} aria-label={t.commandPalette.trigger} data-testid="command-palette-trigger">
      <StudioSearchIcon />
      <Typography component="span" variant="body2" noWrap>{t.commandPalette.trigger}</Typography>
      <Typography component="kbd" variant="caption" sx={{ display: { xs: 'none', md: 'inline' }, ml: 'auto' }}>{shortcutHint}</Typography>
    </CommandPaletteTrigger>
    <Dialog open={open} onClose={close} disableRestoreFocus fullWidth maxWidth="sm" fullScreen={compact}
      aria-labelledby={inputId} slotProps={{ transition: { onExited: () => { if (!navigating.current) trigger.current?.focus(); navigating.current = false; } } }}>
      <DialogTitle id={inputId}>{grant ? t.members.grantProduct : t.commandPalette.trigger}</DialogTitle>
      <DialogContent>
        <TextField autoFocus fullWidth value={query} placeholder={t.commandPalette.placeholder}
          onChange={(event) => { setQuery(event.target.value); setSelectedId(null); }}
          slotProps={{ htmlInput: { role: 'combobox', 'aria-label': t.commandPalette.trigger, 'aria-expanded': true, 'aria-controls': listId, 'aria-autocomplete': 'list', 'aria-activedescendant': active === undefined ? undefined : `${listId}-${selected}`, maxLength: 512 } }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const next = commands[(selected + (event.key === 'ArrowDown' ? 1 : -1) + commands.length) % commands.length];
              setSelectedId(next?.id ?? null);
            } else if (event.key === 'Enter' && active !== undefined) {
              event.preventDefault();
              choose(active);
            }
          }} />
        {loading ? <LinearProgress aria-label={t.common.loading} /> : null}
        {failed === undefined ? null : <Alert severity="error">{localizePanelError(failed.error, t)}</Alert>}
        <CommandPaletteResults>
          <List id={listId} role="listbox" aria-label={t.commandPalette.results}>
            {commands.map((command, index) => <ListItemButton component="li" role="option" key={command.id} id={`${listId}-${index}`}
              tabIndex={-1} aria-selected={selected === index} selected={selected === index} onClick={() => choose(command)}>
              <ListItemIcon><CommandIcon to={command.to} /></ListItemIcon>
              <ListItemText primary={command.label} secondary={command.detail} />
            </ListItemButton>)}
          </List>
          {commands.length === 0 && !loading ? <Typography role="status">{t.commandPalette.empty}</Typography> : null}
        </CommandPaletteResults>
        <Button onClick={close}>{t.common.close}</Button>
        <Typography variant="caption">{t.commandPalette.keyboardHint}</Typography>
      </DialogContent>
    </Dialog>
  </>;
};
