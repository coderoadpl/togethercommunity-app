import { useId, useRef, useState, type FormEventHandler, type ReactNode } from 'react';
import { Box, IconButton, Stack, SvgIcon, useMediaQuery } from '@mui/material';

import { BrandMark } from '../../branding.js';
import { ChevronDownIcon } from '../../components/ui/account-icons.js';
import { closesOnEscape } from '../../components/ui/CheckoutStepParts.js';
import { LanguageSwitcher } from '../../components/ui/LanguageSwitcher.js';
import { useTranslations } from '../../i18n/index.js';
import { CheckoutColumns, checkoutDesktopQuery, CheckoutInlineToggle, CheckoutRail, CheckoutSummaryTotal } from '../../theme.js';
import { checkoutFormKeyDown } from './checkout-keys.js';

export const CheckoutLayout = ({ children, summary, summaryTotal, summaryNeedsAttention, footer, onSubmit, disabled, payDisabled }: {
  children: ReactNode;
  summary: ReactNode;
  summaryTotal: string;
  summaryNeedsAttention: boolean;
  footer: ReactNode;
  onSubmit: FormEventHandler<HTMLFormElement>;
  disabled: boolean;
  payDisabled: boolean;
}) => {
  const t = useTranslations();
  const rail = useRef<HTMLElement>(null);
  const id = useId();
  const summaryPanelId = `${id}-panel`;
  const mobile = useMediaQuery(`not all and ${checkoutDesktopQuery}`);
  const [expanded, setExpanded] = useState(summaryNeedsAttention);
  const [attention, setAttention] = useState(summaryNeedsAttention);
  if (attention !== summaryNeedsAttention) {
    setAttention(summaryNeedsAttention);
    if (summaryNeedsAttention) setExpanded(true);
  }
  const open = !mobile || expanded;
  const revealSummary = () => {
    if (mobile) setExpanded(true);
    rail.current?.scrollTo?.(0, 0);
    rail.current?.scrollIntoView?.({ block: 'start' });
    rail.current?.focus({ preventScroll: true });
  };
  return (
    <main>
      <Box component="form" onSubmit={onSubmit} onKeyDown={checkoutFormKeyDown(payDisabled)}>
        <CheckoutColumns role="presentation" disabled={disabled}>
          <Stack component="header" direction="row" sx={{ gridArea: 'brand', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
            <LanguageSwitcher inline />
            <BrandMark size="compact" />
            <IconButton type="button" color="inherit" aria-label={t.checkout.cartTitle} aria-controls={id} onClick={revealSummary}>
              <SvgIcon><path fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" d="M4.5 7.5h15l1 13h-17zM9 10V6a3 3 0 0 1 6 0v4" /></SvgIcon>
            </IconButton>
          </Stack>
          <CheckoutRail ref={rail} id={id} tabIndex={-1} aria-label={t.checkout.cartTitle} {...(mobile ? closesOnEscape : {})}>
            {mobile ? (
              <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
                <CheckoutInlineToggle
                  type="button"
                  data-testid="checkout-summary-toggle"
                  aria-expanded={expanded}
                  aria-controls={summaryPanelId}
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? t.checkout.summaryHide : t.checkout.summaryShow}
                  <ChevronDownIcon />
                </CheckoutInlineToggle>
                <CheckoutSummaryTotal data-testid="checkout-mobile-summary-total" aria-live="polite" aria-atomic="true">
                  {summaryTotal}
                </CheckoutSummaryTotal>
              </Stack>
            ) : null}
            <Box
              id={summaryPanelId}
              hidden={!open}
              sx={{ pt: mobile ? '0.75rem' : 0 }}
              onInvalidCapture={(event) => {
                if (open || !(event.target instanceof HTMLInputElement)) return;
                const input = event.target;
                event.preventDefault();
                setExpanded(true);
                window.requestAnimationFrame(() => input.reportValidity());
              }}
            >
              {summary}
            </Box>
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
