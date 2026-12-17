import { Stack } from '@mui/material';
import { CopyButton } from '../../../components/ui/CopyField.js';
import { useTranslations } from '../../../i18n/index.js';
import { CopyFieldText, PathText } from '../../../theme.js';

export const OrderNumber = ({ id, shortened = false, copyable = true }: { id: string; shortened?: boolean; copyable?: boolean }) => {
  const t = useTranslations();
  const visible = shortened && id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
  return <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', minWidth: 0 }}>
    {shortened
      ? <PathText component="code" noWrap title={id} sx={{ minWidth: 0 }}>{visible}</PathText>
      : <CopyFieldText title={id} sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>{visible}</CopyFieldText>}
    {copyable ? <CopyButton value={id} label={t.sales.copyOrderNumber} manualFallback /> : null}
  </Stack>;
};
