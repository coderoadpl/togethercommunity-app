import { useLocation } from '@tanstack/react-router';
import { oauth2ErrorSchema } from '#core/domain/oauth2.js';

import { OAuthErrorView } from './OAuthConsentView.js';

export const OAuthErrorPage = () => {
  const search = useLocation({ select: (location) => location.searchStr });
  const codes = new URLSearchParams(search).getAll('code');
  const code = oauth2ErrorSchema.safeParse(codes.length === 1 ? codes[0] : null);
  return <><meta name="referrer" content="same-origin" /><OAuthErrorView code={code.success ? code.data : 'invalid_request'} /></>;
};
