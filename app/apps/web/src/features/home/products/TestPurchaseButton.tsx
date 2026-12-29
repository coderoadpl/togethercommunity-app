import { Alert, Button, Stack, Typography } from '@mui/material';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { actions } from '../../../api.js';
import { localizePanelError, useTranslations } from '../../../i18n/index.js';

const separateCheckoutHost = (checkoutOrigin: string): boolean => {
  try {
    return new URL(checkoutOrigin).hostname !== window.location.hostname;
  } catch {
    return false;
  }
};

export const TestPurchaseButton = ({ productId, disabled }: { productId: string; disabled: boolean }) => {
  const t = useTranslations();
  const [blocked, setBlocked] = useState(false);
  const mint = useMutation(actions.checkoutTestTokenMint);
  const surfaces = useQuery(actions.publicSurfaces);
  const open = () => {
    setBlocked(false);
    // The tab must open inside the click handler: pop-up blockers refuse a window opened after the request resolves.
    const tab = window.open('', '_blank');
    if (tab === null) {
      setBlocked(true);
      return;
    }
    tab.opener = null;
    mint.mutate({ productId }, {
      onSuccess: ({ url }) => tab.location.replace(url),
      onError: () => tab.close(),
    });
  };
  if (surfaces.data === undefined || !separateCheckoutHost(surfaces.data.origins.checkout)) return null;
  return (
    <Stack spacing={1}>
      <Button variant="outlined" data-testid="studio-test-purchase" disabled={disabled || mint.isPending} onClick={open}>{t.studioEditor.testPurchase}</Button>
      <Typography variant="body2" color="text.secondary">{t.studioEditor.testPurchaseHint}</Typography>
      {blocked ? <Alert severity="warning">{t.studioEditor.testPurchaseBlocked}</Alert> : null}
      {mint.isError ? <Alert severity="error">{localizePanelError(mint.error, t)}</Alert> : null}
    </Stack>
  );
};
