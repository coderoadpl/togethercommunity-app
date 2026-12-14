import { Stack } from '@mui/material';
import { CopyButton } from '../../../components/ui/CopyField.js';
import { useTranslations } from '../../../i18n/index.js';
import { CopyFieldText } from '../../../theme.js';

export const OrderNumber = ({ id, shortened = false }: { id: string; shortened?: boolean }) => {
  const t = useTranslations();
  const visible = shortened && id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
  return <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', minWidth: 0 }}>
    <CopyFieldText title={id} sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>{visible}</CopyFieldText>
    <CopyButton value={id} label={t.sales.copyOrderNumber} manualFallback />
  </Stack>;
};
