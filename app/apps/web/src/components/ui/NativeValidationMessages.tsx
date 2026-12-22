import { useEffect, useState } from 'react';

import { useLanguage } from '../../i18n/index.js';
import { createNativeValidationLocalizer } from './native-validation.js';

export const NativeValidationMessages = () => {
  const { t: messages, language } = useLanguage();
  const [localizer] = useState(() => createNativeValidationLocalizer({ messages, language }));
  useEffect(() => localizer.attach(document), [localizer]);
  useEffect(() => {
    localizer.setCopy({ messages, language });
  }, [localizer, messages, language]);
  return null;
};
