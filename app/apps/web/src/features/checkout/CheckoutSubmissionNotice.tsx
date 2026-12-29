import type { ReactNode } from 'react';
import { Button, Stack, Typography } from '@mui/material';

import { BrandMark } from '../../branding.js';
import { FocusCard } from '../../components/layout/FocusCard.js';
import { LanguageSwitcher } from '../../components/ui/LanguageSwitcher.js';
import { useTranslations } from '../../i18n/index.js';
import { CardTitle } from '../../theme.js';

export const CheckoutSubmissionNotice = ({ url, footer }: { url: string; footer?: ReactNode }) => {
  const t = useTranslations();
  return (
    <FocusCard brand={<BrandMark size="compact" />} eyebrow={t.checkout.orderEyebrow}
      headerAction={<LanguageSwitcher inline />} footer={footer}>
      <Stack useFlexGap spacing="1rem">
        <Stack useFlexGap spacing="1rem" role="status" aria-live="polite" aria-atomic="true">
          <CardTitle variant="h1">{t.checkout.freeOrderSubmittedTitle}</CardTitle>
          <Typography variant="body1">{t.checkout.freeOrderSubmittedBody}</Typography>
        </Stack>
        <Button href={url} variant="contained" fullWidth>{t.checkout.viewOrderStatus}</Button>
      </Stack>
    </FocusCard>
  );
};
