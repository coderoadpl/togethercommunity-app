import { writeFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { z } from 'zod';
import { err, integrationUnavailable, ok, type AppError, type Result } from '#core/domain/index.js';
import { furgonetkaConfirmationSchema, furgonetkaPackageIdSchema, furgonetkaQuoteInputSchema, type FurgonetkaShipmentView } from '#core/domain/furgonetka-fulfilment.js';

const quote = furgonetkaQuoteInputSchema.pick({ format: true, receiverCompany: true });
export const furgonetkaQuoteOptions = quote;
export const furgonetkaBuyOptions = quote.extend({ confirmation: furgonetkaConfirmationSchema, markShipped: z.boolean().optional() });
export const furgonetkaRefreshOptions = z.object({ markShipped: z.boolean().optional(), reconcilePackageId: furgonetkaPackageIdSchema.optional() });
export const furgonetkaQuoteFlags = (command: Command) => command.option('--format <format>', 'pdf_a6, zpl or digital (default: workspace setting)')
  .option('--receiver-company <name>', 'recipient company when the service requires it');
export const furgonetkaShipFlag = (command: Command) => command.option('--mark-shipped', 'mark the order shipped when tracking is available; email the buyer for live orders');
export const furgonetkaRefreshFlags = (command: Command) => furgonetkaShipFlag(command)
  .option('--reconcile-package-id <id>', 'adopt a matching draft by its Furgonetka ID without buying or dispatching');
export const furgonetkaQuoteLine = (quote: { grossCents: number; expiresAt: string; handle: string }) =>
  `${(quote.grossCents / 100).toFixed(2)} PLN gross until ${quote.expiresAt}\n--confirmation ${quote.handle}`;
export const furgonetkaShipmentLine = (shipment: FurgonetkaShipmentView) => {
  if (shipment.state === 'regulations_required') return 'A workspace owner must review and accept the current Furgonetka terms in Studio. Get a fresh quote before buying.';
  if (shipment.state === 'reconciliation_required' || shipment.state === 'charge_pending') return 'Furgonetka has not confirmed the operation. Refresh the existing attempt instead of starting another purchase.';
  if (shipment.state === 'charge_failed') return 'Furgonetka confirmed no purchase. Get a fresh quote and confirm it to retry.';
  const number = shipment.trackingNumber === null ? '' : `: ${shipment.trackingNumber}`;
  const status = shipment.trackingState === undefined ? '' : ` (${shipment.trackingState})`;
  const sendingCode = shipment.format === 'digital' ? ' (retrieve the sending code in Studio)' : '';
  return `${shipment.state}${number}${status}${sendingCode}`;
};

type File = { bytes: Uint8Array; contentType: string; filename: string };
export const writeFurgonetkaLabel = async (result: Result<File | null, AppError>, out: string) => {
  if (!result.ok) return result;
  if (result.value === null) return err(integrationUnavailable('Furgonetka has not generated a label yet. Retry the download later.'));
  const { bytes, contentType, filename } = result.value;
  await writeFile(out, bytes, { flag: 'wx' });
  return ok({ filename, contentType, bytes: bytes.byteLength, out });
};
export const furgonetkaLabelLine = (file: { filename: string; bytes: number; out: string }) => `wrote ${file.filename} (${String(file.bytes)} bytes) to ${file.out}`;
