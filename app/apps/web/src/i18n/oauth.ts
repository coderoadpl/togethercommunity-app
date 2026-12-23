import type { Language } from '#core/domain/index.js';

import { useLanguage } from './language.js';
import type { OAuthMessages } from './messages.js';
import { oauthEn } from './oauth.en.js';
import { oauthPl } from './oauth.pl.js';

const dictionaries: Record<Language, OAuthMessages> = { pl: oauthPl, en: oauthEn };

export const useOAuthTranslations = (): OAuthMessages => dictionaries[useLanguage().language];
