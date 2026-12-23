import { useTranslations } from './language.js';
import type { OAuthMessages } from './messages.js';

export const useOAuthTranslations = (): OAuthMessages => useTranslations().oauth;
