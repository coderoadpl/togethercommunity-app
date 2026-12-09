import { integrationUnavailable, validation, type AppError } from '#core/domain/errors.js';
import { renderFa3Invoice } from '#core/domain/fa3.js';
import { err, ok, type Result } from '#core/domain/result.js';
import type { Fa3Validator } from '#core/server/index.js';

import { fa3Schemas } from './fa3-schemas.generated.js';

const schemaBase = 'memory:///';
const schemaEntry = 'schemat_FA(3)_v1-0E.xsd';
const unavailable = () => err(integrationUnavailable('FA(3) XSD validator is unavailable'));
const invalid = (details: string) => err(validation('Generated FA(3) failed XSD validation', details));

export const compileFa3Schema = async (embedded: Readonly<Record<string, string>>) => {
  const library = await import('libxml2-wasm');
  const { ParseOption, XmlBufferInputProvider, XmlDocument, XsdValidator } = library;
  const options = ParseOption.XML_PARSE_NO_XXE | ParseOption.XML_PARSE_NONET;
  const entry = embedded[schemaEntry];
  if (entry === undefined) throw new Error('Missing FA(3) schema entry');
  const buffers = Object.fromEntries(Object.entries(embedded).map(([path, base64]) => [
    `${schemaBase}${path}`, Buffer.from(base64, 'base64'),
  ]));
  const provider = new XmlBufferInputProvider(buffers);
  let refusedLocation = false;
  const locationError = () => new Error('FA(3) schema location is outside the embedded set');

  library.xmlCleanupInputProvider();
  try {
    if (!library.xmlRegisterInputProvider({
      match: () => true,
      open: (location) => {
        const descriptor = provider.open(location);
        if (descriptor === undefined) refusedLocation = true;
        return descriptor;
      },
      read: (descriptor, buffer) => provider.read(descriptor, buffer),
      close: (descriptor) => provider.close(descriptor),
    })) throw new Error('Could not register the FA(3) schema resolver');

    const document = XmlDocument.fromBuffer(Buffer.from(entry, 'base64'), {
      url: `${schemaBase}${schemaEntry}`,
      option: options,
    });
    try {
      const schema = XsdValidator.fromDoc(document);
      if (refusedLocation) {
        schema.dispose();
        throw locationError();
      }
      return { library, schema, options };
    } finally {
      document.dispose();
    }
  } catch (cause) {
    if (refusedLocation) throw locationError();
    throw cause;
  } finally {
    library.xmlCleanupInputProvider();
  }
};

const COMPILE_RETRY_MS = 30_000;
let compiled: Promise<Awaited<ReturnType<typeof compileFa3Schema>> | null> | undefined;
let retryCompileAt = 0;

const getCompiledSchema = () => {
  if (compiled !== undefined) return compiled;
  if (performance.now() < retryCompileAt) return null;
  compiled = compileFa3Schema(fa3Schemas).catch(() => {
    retryCompileAt = performance.now() + COMPILE_RETRY_MS;
    compiled = undefined;
    return null;
  });
  return compiled;
};

const validate = async (xml: string): Promise<Result<void, AppError>> => {
  const state = await getCompiledSchema();
  if (state === null) return unavailable();
  const { library, schema, options } = state;
  try {
    const document = library.XmlDocument.fromString(xml, { option: options });
    try {
      if (document.dtd !== null) return invalid('-: Document type declarations are not allowed');
      schema.validate(document);
      return ok(undefined);
    } finally {
      document.dispose();
    }
  } catch (cause) {
    if (cause instanceof library.XmlParseError || cause instanceof library.XmlValidateError) {
      const details = cause.details.map(({ line, message }) => `-:${String(line)}: ${message.trim()}`).join('\n');
      if (details !== '') return invalid(details);
    }
    return unavailable();
  }
};

export const createFa3XsdValidator = (): Fa3Validator => ({ validate });

const probeValidator = async (): Promise<'ok' | 'unavailable'> => {
  const xml = renderFa3Invoice({
    invoiceNumber: 'PROBE/1',
    issueDate: '2026-07-27',
    generatedAt: '2026-07-27T00:00:00Z',
    seller: { nip: '5555555555', name: 'Example Seller', addressLine: '1 Simple St' },
    buyer: null,
    productName: 'Sample',
    grossAmountCents: 123,
    discountCents: 0,
    vat: { kind: 'rate', percent: 23 },
  });
  return (await validate(xml)).ok ? 'ok' : 'unavailable';
};

let health: ReturnType<typeof probeValidator> | undefined;

export const getFa3ValidatorHealth = (): ReturnType<typeof probeValidator> =>
  (health ??= probeValidator().catch(() => 'unavailable' as const).then((status) => {
    if (status !== 'ok') health = undefined;
    return status;
  }));
