import type { Language } from '#core/domain/index.js';

import { crossBorderEn } from './cross-border.en.js';
import { crossBorderPl } from './cross-border.pl.js';
import { useLanguage } from './language.js';

export type CrossBorderCopy = typeof crossBorderPl;

const crossBorderCopy: Record<Language, CrossBorderCopy> = { en: crossBorderEn, pl: crossBorderPl };

export const useCrossBorderCopy = (): CrossBorderCopy => crossBorderCopy[useLanguage().language];
