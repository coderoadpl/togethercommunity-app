import { useEffect, useState } from 'react';

import { useTranslations } from '../../i18n/index.js';
import { createNativeValidationLocalizer } from './native-validation.js';

export const NativeValidationMessages = () => {
  const t = useTranslations();
  const [localizer] = useState(() => createNativeValidationLocalizer(t));
  useEffect(() => localizer.attach(document), [localizer]);
  useEffect(() => {
    localizer.setMessages(t);
  }, [localizer, t]);
  return null;
};
