import { Box, Button, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';

import { errorCodeOf, useTranslations } from '../../i18n/index.js';

type LookupStatus = 'loading' | 'found' | 'notFound' | 'rateLimited' | 'unavailable';

export const BillingLookupButton = <T,>({ disabled, lookup, onFound }: {
  disabled: boolean;
  lookup: (signal: AbortSignal) => Promise<T>;
  onFound: (billing: T) => void;
}) => {
  const { billingLookup: copy } = useTranslations();
  const [status, setStatus] = useState<LookupStatus | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const run = async () => {
    if (disabled || active.current !== null) return;
    const request = new AbortController();
    active.current = request;
    setStatus('loading');
    try {
      const result = await lookup(request.signal);
      if (request.signal.aborted) return;
      onFound(result);
      setStatus('found');
    } catch (error) {
      if (request.signal.aborted) return;
      const code = errorCodeOf(error);
      setStatus(code === 'not_found' ? 'notFound' : code === 'rate_limited' ? 'rateLimited' : 'unavailable');
    } finally {
      active.current = null;
    }
  };

  return (
    <Box>
      <Button type="button" variant="outlined" size="small" disabled={disabled} loading={status === 'loading'} onClick={() => void run()}>
        {copy.action}
      </Button>
      <Typography role="status" component="div" variant="body2" color="text.secondary">
        {status === null ? null : copy[status]}
      </Typography>
    </Box>
  );
};
