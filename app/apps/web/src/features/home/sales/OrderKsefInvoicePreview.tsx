import {
  Alert, AlertTitle, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography, useMediaQuery, useTheme,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';

import { actions } from '../../../api.js';
import { localizeInvoiceError, useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatPrice } from '../../../lib/format.js';

const savePreviewFile = (file: Blob, filename: string) => {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
};

const PreviewDialog = ({ orderId, onClose }: { orderId: string; onClose: () => void }) => {
  const t = useTranslations();
  const copy = t.sales.invoicePreview;
  const { language } = useLanguage();
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const titleId = useId();
  const xmlId = useId();
  const [showXml, setShowXml] = useState(false);
  const [clipboard, setClipboard] = useState<'copied' | 'failed' | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const preview = useQuery({ ...actions.previewKsefInvoice(orderId), retry: false, gcTime: 0, refetchOnWindowFocus: false });
  const downloadPdf = async () => {
    setDownloadingPdf(true);
    setPdfError(null);
    try {
      const { bytes, filename, contentType } = await queryClient.fetchQuery({ ...actions.downloadKsefInvoicePreview(orderId), retry: false });
      savePreviewFile(new Blob([Uint8Array.from(bytes)], { type: contentType }), filename);
    } catch (error) {
      setPdfError(localizeInvoiceError(error, t));
    } finally {
      setDownloadingPdf(false);
    }
  };
  const data = preview.data;
  const summary = data?.summary;
  const amount = (cents: number) => summary === undefined ? '' : formatPrice(cents, summary.currency, language);
  const copyXml = async (xml: string) => {
    try {
      await navigator.clipboard.writeText(xml);
      setClipboard('copied');
    } catch {
      setClipboard('failed');
    }
  };

  return (
    <Dialog open fullWidth fullScreen={fullScreen} maxWidth="sm" onClose={onClose} aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{copy.action}</DialogTitle>
      <DialogContent>
        <Stack useFlexGap spacing="0.75rem" sx={{ pt: '0.25rem' }}>
          <Alert severity="warning">{copy.notice}</Alert>
          {preview.isPending ? <Typography role="status">{copy.loading}</Typography> : null}
          {preview.isError ? <Alert severity="error">{localizeInvoiceError(preview.error, t)}</Alert> : null}
          {data !== undefined && summary !== undefined ? <>
            <Alert severity={data.xsdValid === true ? 'success' : data.xsdValid === false ? 'error' : 'warning'}>
              <AlertTitle>{data.xsdValid === true ? copy.pass : data.xsdValid === false ? copy.fail : copy.unavailable}</AlertTitle>
              {data.xsdValid === false && data.xsdErrors.length > 0 ? (
                <Box component="ul" sx={{ m: 0, pl: '1.25rem', overflowWrap: 'anywhere' }}>
                  {data.xsdErrors.map((error, index) => <li key={`${String(index)}-${error}`}>{error}</li>)}
                </Box>
              ) : null}
            </Alert>
            {data.structural.ok ? null : <Alert severity="error">
              <AlertTitle>{copy.structuralFail}</AlertTitle>
              {data.structural.errors.join(', ')}
            </Alert>}
            <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="1.5rem">
              <Typography variant="body2"><strong>{copy.issueDate}:</strong> {summary.issueDate}</Typography>
              <Typography variant="body2"><strong>{copy.saleDate}:</strong> {summary.saleDate ?? copy.sameDay}</Typography>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap spacing="1.5rem">
              {([[copy.seller, summary.seller], [copy.buyer, summary.buyer]] as const).map(([label, party]) => (
                <Box key={label} sx={{ flex: 1, overflowWrap: 'anywhere' }}>
                  <Typography component="h3" variant="subtitle2">{label}</Typography>
                  <Typography variant="body2">{party.name}</Typography>
                  {party.nip === null ? null : <Typography variant="body2">NIP: {party.nip}</Typography>}
                  <Typography variant="body2">{party.addressLine}</Typography>
                </Box>
              ))}
            </Stack>
            <TableContainer>
              <Table size="small" aria-label={copy.vatRate}>
                <TableHead><TableRow>
                  <TableCell>{copy.vatRate}</TableCell>
                  <TableCell align="right">{copy.net}</TableCell>
                  <TableCell align="right">{copy.vat}</TableCell>
                  <TableCell align="right">{copy.gross}</TableCell>
                </TableRow></TableHead>
                <TableBody>
                  {summary.vatTotals.map((row) => <TableRow key={row.vatRate}>
                    <TableCell component="th" scope="row">{row.vatRate === 'exempt' ? copy.exempt : `${String(row.vatRate)}%`}</TableCell>
                    <TableCell align="right">{amount(row.netCents)}</TableCell>
                    <TableCell align="right">{amount(row.vatCents)}</TableCell>
                    <TableCell align="right">{amount(row.grossCents)}</TableCell>
                  </TableRow>)}
                  <TableRow>
                    <TableCell component="th" scope="row">{copy.total}</TableCell>
                    <TableCell align="right">{amount(summary.totals.netCents)}</TableCell>
                    <TableCell align="right">{amount(summary.totals.vatCents)}</TableCell>
                    <TableCell align="right">{amount(summary.totals.grossCents)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </TableContainer>
            {summary.exemption === null ? null : <Typography variant="body2">{summary.exemption.field}: {summary.exemption.basis}</Typography>}
            <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ flexWrap: 'wrap' }}>
              <Button variant="outlined" disabled={downloadingPdf} onClick={() => void downloadPdf()}>{copy.pdf}</Button>
              <Button aria-expanded={showXml} aria-controls={xmlId} onClick={() => setShowXml(!showXml)}>{showXml ? copy.hideXml : copy.showXml}</Button>
              {showXml ? <>
                <Button onClick={() => void copyXml(data.xml)}>{copy.copy}</Button>
                <Button onClick={() => savePreviewFile(new Blob([data.xml], { type: 'application/xml' }), `${summary.invoiceNumber.toLowerCase().replaceAll('/', '-')}.xml`)}>{copy.downloadXml}</Button>
              </> : null}
            </Stack>
            {pdfError === null ? null : <Alert severity="error">{pdfError}</Alert>}
            {clipboard === 'failed' ? <Alert severity="error">{copy.copyFailed}</Alert> : null}
            {clipboard === 'copied' ? <Typography role="status" variant="body2">{copy.copied}</Typography> : null}
            <Box component="pre" id={xmlId} hidden={!showXml} tabIndex={showXml ? 0 : -1}
              sx={{ m: 0, p: '0.75rem', maxHeight: '15rem', overflow: 'auto', bgcolor: 'action.hover', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {showXml ? data.xml : null}
            </Box>
          </> : null}
        </Stack>
      </DialogContent>
      <DialogActions><Button onClick={onClose}>{copy.close}</Button></DialogActions>
    </Dialog>
  );
};

export const OrderKsefInvoicePreview = ({ orderId }: { orderId: string }) => {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="text" onClick={() => setOpen(true)}>{t.sales.invoicePreview.action}</Button>
    {open ? <PreviewDialog orderId={orderId} onClose={() => setOpen(false)} /> : null}
  </>;
};
