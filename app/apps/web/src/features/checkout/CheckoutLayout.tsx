import { useId, useRef, type FormEventHandler, type ReactNode } from 'react';
import { Box, IconButton, Stack, SvgIcon } from '@mui/material';

import { BrandMark } from '../../branding.js';
import { LanguageSwitcher } from '../../components/ui/LanguageSwitcher.js';
import { useTranslations } from '../../i18n/index.js';
import { CheckoutColumns, CheckoutRail } from '../../theme.js';
import { checkoutFormKeyDown } from './checkout-keys.js';

export const CheckoutLayout = ({ children, summary, footer, onSubmit, disabled, payDisabled }: {
  children: ReactNode;
  summary: ReactNode;
  footer: ReactNode;
  onSubmit: FormEventHandler<HTMLFormElement>;
  disabled: boolean;
  payDisabled: boolean;
}) => {
  const t = useTranslations();
  const rail = useRef<HTMLElement>(null);
  const id = useId();
  return (
    <main>
      <Box component="form" onSubmit={onSubmit} onKeyDown={checkoutFormKeyDown(payDisabled)}>
        <CheckoutColumns role="presentation" disabled={disabled}>
          <Stack component="header" direction="row" sx={{ gridArea: 'brand', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
            <LanguageSwitcher inline />
            <BrandMark size="compact" />
            <IconButton type="button" color="inherit" aria-label={t.checkout.cartTitle} aria-controls={id} onClick={() => {
              rail.current?.scrollTo?.(0, 0);
              rail.current?.scrollIntoView?.({ block: 'nearest' });
              rail.current?.focus();
            }}>
              <SvgIcon><path fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" d="M4.5 7.5h15l1 13h-17zM9 10V6a3 3 0 0 1 6 0v4" /></SvgIcon>
            </IconButton>
          </Stack>
          <CheckoutRail ref={rail} id={id} tabIndex={-1} aria-label={t.checkout.cartTitle}>
            {summary}
          </CheckoutRail>
          <Stack useFlexGap spacing="1.25rem" sx={{ gridArea: 'buyer', minWidth: 0 }}>
            {children}
            {footer}
          </Stack>
        </CheckoutColumns>
      </Box>
    </main>
  );
};
