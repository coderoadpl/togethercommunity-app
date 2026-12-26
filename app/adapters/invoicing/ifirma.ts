import { createHmac } from 'node:crypto';

import { z } from 'zod';

import {
  err,
  integrationAuth,
  integrationUnavailable,
  invoicePositionQuantity,
  invoicePositionUnitCents,
  ok,
  orderSoldAt,
  validation,
  warsawCalendarDate,
  type AppError,
} from '#core/domain/index.js';
import type { InvoicingPort } from '#core/server/index.js';

const IFIRMA_BASE_URL = 'https://www.ifirma.pl/iapi';
const IFIRMA_KEY_NAME = 'faktura';

// https://api.ifirma.pl/faq/ describes code 100 only as a "technical problem", so it does not settle whether a document exists.
const DOCUMENTED_REFUSAL_CODES = new Set([101, 102, 200, 201, 202, 400, 401, 402, 403, 499, 500]);

const providerResponseSchema = z.object({
  response: z.object({
    Kod: z.number(),
    Informacja: z.string().optional(),
  }).passthrough(),
});

const createAnswerSchema = z.object({ response: z.record(z.string(), z.unknown()) });

const invoiceDocumentItemSchema = z.object({
  PelnyNumer: z.string().optional(),
  CzyWyslano: z.boolean().optional(),
}).passthrough();

const invoiceDocumentBodySchema = invoiceDocumentItemSchema.extend({
  Wynik: z.union([
    invoiceDocumentItemSchema,
    z.array(invoiceDocumentItemSchema),
  ]).optional(),
});

const invoiceDocumentEnvelopeSchema = z.object({
  response: invoiceDocumentBodySchema.extend({
    Kod: z.literal(0),
    Informacja: z.string().optional(),
  }),
});

const invoiceDocumentSchema = z.union([
  invoiceDocumentEnvelopeSchema,
  invoiceDocumentBodySchema,
]);

type IfirmaConfig = Parameters<InvoicingPort['testConnection']>[0]['config'];

const invoiceApiKeyBytes = (invoiceApiKey: string): Buffer => {
  if (invoiceApiKey.length === 0 || invoiceApiKey.length % 2 !== 0 || !/^[\dA-Fa-f]+$/.test(invoiceApiKey)) {
    throw new Error('Invalid iFirma invoice API key');
  }
  return Buffer.from(invoiceApiKey, 'hex');
};

export const ifirmaAuthenticationHeader = (
  url: string,
  config: IfirmaConfig,
  requestContent = '',
): string => {
  // iFirma requires query parameters to be excluded from the signed URL: https://api.ifirma.pl/naglowek-autoryzacji/
  const signedUrl = url.split('?')[0] ?? url;
  const digest = createHmac('sha1', invoiceApiKeyBytes(config.invoiceApiKey))
    .update(`${signedUrl}${config.username}${IFIRMA_KEY_NAME}${requestContent}`)
    .digest('hex');
  return `IAPIS user=${config.username}, hmac-sha1=${digest}`;
};

export const ifirmaInvoicePayload = (
  input: Parameters<InvoicingPort['issueInvoice']>[0],
  issueDate: string,
) => {
  const grossAmount = input.order.amountCents / 100;
  const billing = input.billing;
  const discount = (input.order.discountCents / 100).toFixed(2);
  const position = input.vat.kind === 'exempt'
    ? {
        StawkaVat: null,
        Ilosc: 1,
        CenaJednostkowa: grossAmount,
        NazwaPelna: input.order.couponId === null
          ? input.productName
          : `${input.productName} (coupon discount: PLN ${discount})`,
        Jednostka: 'szt.',
        TypStawkiVat: 'ZW',
        PodstawaPrawna: input.vat.basis,
      }
    : {
        StawkaVat: input.vat.percent / 100,
        Ilosc: 1,
        CenaJednostkowa: grossAmount,
        NazwaPelna: input.order.couponId === null
          ? input.productName
          : `${input.productName} (coupon discount: PLN ${discount})`,
        Jednostka: 'szt.',
        PKWiU: '',
        TypStawkiVat: 'PRC',
      };
  const exemptionBases = input.positions === undefined
    ? (input.vat.kind === 'exempt' ? [input.vat.basis] : [])
    : [...new Set(input.positions.flatMap((line) => line.vat.kind === 'exempt' ? [line.vat.basis] : []))];
  return {
    Zaplacono: grossAmount,
    ZaplaconoNaDokumencie: grossAmount,
    LiczOd: 'BRT',
    NumerKontaBankowego: null,
    DataWystawienia: issueDate,
    DataSprzedazy: warsawCalendarDate(orderSoldAt(input.order)),
    FormatDatySprzedazy: 'DZN',
    TerminPlatnosci: null,
    SposobZaplaty: 'ELE',
    RodzajPodpisuOdbiorcy: 'BWO',
    WidocznyNumerBdo: false,
    Numer: null,
    ...(exemptionBases.length > 0 ? { Uwagi: `Zwolnienie z VAT: ${exemptionBases.join('; ')}` } : {}),
    Pozycje: input.positions === undefined ? [position] : input.positions.map((line) => line.vat.kind === 'exempt'
      ? { StawkaVat: null, Ilosc: invoicePositionQuantity(line), CenaJednostkowa: invoicePositionUnitCents(line, line.grossCents) / 100, NazwaPelna: line.name, Jednostka: 'szt.', TypStawkiVat: 'ZW', PodstawaPrawna: line.vat.basis }
      : { StawkaVat: line.vat.percent / 100, Ilosc: invoicePositionQuantity(line), CenaJednostkowa: invoicePositionUnitCents(line, line.grossCents) / 100, NazwaPelna: line.name, Jednostka: 'szt.', PKWiU: '', TypStawkiVat: 'PRC' }),
    Kontrahent: {
      Nazwa: billing?.companyName || 'Klient detaliczny',
      Identyfikator: null,
      PrefiksUE: null,
      NIP: billing?.nip ?? null,
      Ulica: billing?.address ?? '',
      KodPocztowy: billing?.postalCode || '00-000',
      Kraj: 'Polska',
      KodKraju: billing?.country ?? 'PL',
      Miejscowosc: billing?.city || 'Nie podano',
      OsobaFizyczna: billing?.nip == null,
    },
  };
};

const errorDetail = (information: string | undefined): string =>
  information === undefined || information.trim() === ''
    ? ''
    : ` iFirma says: ${information.trim().slice(0, 300)}`;

const providerError = (
  status: number,
  code: number | null,
  information: string | undefined,
  action: string,
): AppError => {
  if (status === 401 || status === 403 || (code !== null && code >= 400 && code <= 403)) {
    return integrationAuth(
      `iFirma rejected the username or faktura API key. Update both in Integrations → Invoices.${errorDetail(information)}`,
    );
  }
  if (code === 100 || status >= 500) {
    return integrationUnavailable(
      `iFirma could not ${action} because its API reported a technical failure. Retry later.${errorDetail(information)}`,
    );
  }
  return validation(
    `iFirma could not ${action}. Check the account configuration and invoice data.${errorDetail(information)}`,
  );
};

const responseError = async (response: Response, action: string): Promise<AppError> => {
  const parsed = providerResponseSchema.safeParse(
    await response.clone().json().catch(() => null),
  );
  return providerError(
    response.status,
    parsed.success ? parsed.data.response.Kod : null,
    parsed.success ? parsed.data.response.Informacja : undefined,
    action,
  );
};

const authenticatedFetch = (
  fetcher: typeof fetch,
  url: string,
  config: IfirmaConfig,
  init: RequestInit = {},
  singleAttemptBody = '',
): Promise<Response> => {
  const headers = new Headers(init.headers);
  if (!headers.has('accept')) headers.set('accept', 'application/json');
  headers.set('Authentication', ifirmaAuthenticationHeader(url, config, singleAttemptBody));
  if (singleAttemptBody !== '') {
    headers.set('content-type', 'application/json; charset=UTF-8');
    headers.set('content-length', String(Buffer.byteLength(singleAttemptBody)));
  }
  return fetcher(url, {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(8_000),
    // Node's fetch sends a string body again after HTTP 421; it cannot replay a stream.
    ...(singleAttemptBody === '' ? {} : { body: new Blob([singleAttemptBody]).stream(), duplex: 'half' }),
  });
};

const invoiceListUrl = (date: string): string =>
  `${IFIRMA_BASE_URL}/faktury.json?dataOd=${date}&dataDo=${date}`;

const invoiceUrl = (providerInvoiceId: string, format: 'json' | 'pdf'): string =>
  `${IFIRMA_BASE_URL}/fakturakraj/${encodeURIComponent(providerInvoiceId)}.${format}`;

const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const isUnfinishedJsonObject = (text: string): boolean =>
  text.trimStart().startsWith('{') && parsedJson(text) === null;

const jsonFieldNames = (json: string): string[] =>
  [...json.matchAll(/("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?/g)].flatMap(([, literal = '', colon]) =>
    colon === undefined ? [] : [String(parsedJson(literal))]);

const quotesCreationFieldName = (text: string): boolean => {
  const unescaped = text.replace(/\\u([\da-f]{4})/gi, (_escape, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  // Broken bytes, UTF-16 padding or a second level of quoting must not hide a name.
  const quotesAndWords = unescaped.replace(/[^"\w]/g, '');
  return /"(?:kod|identyfikator)"/i.test(quotesAndWords);
};

export const hasStrayCreationField = (text: string): boolean => {
  const body = parsedJson(text);
  if (body === null || typeof body === 'string') return quotesCreationFieldName(body ?? text);
  const envelope = createAnswerSchema.safeParse(body);
  const responseNames = envelope.success ? Object.keys(envelope.data.response) : [];
  const expected = responseNames.filter((name) => name === 'Kod' || name === 'Identyfikator');
  // JSON.parse keeps only the last of repeated names, so the raw text is counted.
  const found = jsonFieldNames(text).filter((name) => /^(?:kod|identyfikator)$/i.test(name));
  return found.length !== expected.length;
};

const isMissing = (field: unknown): boolean => field === undefined || field === null;

const readCreateAnswer = (text: string) => {
  const answer = createAnswerSchema.safeParse(parsedJson(text));
  const { Kod, Identyfikator, Informacja } = answer.success ? answer.data.response : {};
  const isBlankIdentifier = typeof Identyfikator === 'string' && Identyfikator.trim() === '';
  const hasIdentifier = !isMissing(Identyfikator) && !isBlankIdentifier;
  const isReadableIdentifier = typeof Identyfikator === 'string' || typeof Identyfikator === 'number';
  return {
    isUnfinished: isUnfinishedJsonObject(text),
    hasStrayCreationField: hasStrayCreationField(text),
    code: typeof Kod === 'number' ? Kod : null,
    hasUnreadableCode: !isMissing(Kod) && typeof Kod !== 'number',
    hasIdentifier,
    providerInvoiceId: hasIdentifier && isReadableIdentifier ? String(Identyfikator) : null,
    information: typeof Informacja === 'string' ? Informacja : undefined,
  };
};

const refusesCreation = (status: number, answer: ReturnType<typeof readCreateAnswer>): boolean => {
  const { code } = answer;
  if (answer.isUnfinished || answer.hasStrayCreationField || answer.hasIdentifier) return false;
  if (answer.hasUnreadableCode || code === 0 || code === 100) return false;
  if (code !== null && DOCUMENTED_REFUSAL_CODES.has(code)) return true;
  return status >= 400 && status < 500 && status !== 408;
};

// A stored `integration_unavailable` without an identifier means an unknown creation, so a refusal must not map to it.
const refusedCreationStatus = (status: number): number => status >= 500 ? 400 : status;

const creationUncertain = (information?: string): AppError => integrationUnavailable(
  `iFirma may have created this invoice, but its answer did not confirm it. Verify the document in iFirma before taking further action.${errorDetail(information)}`,
  { invoiceRefusal: 'provider_create_uncertain' },
);

const unreachable = (action: string): AppError =>
  integrationUnavailable(`iFirma is unreachable. Retry ${action}.`);

const invalidConfig = (config: IfirmaConfig): AppError | null => {
  try {
    invoiceApiKeyBytes(config.invoiceApiKey);
    return config.username.trim() === ''
      ? integrationAuth('The iFirma username is empty. Update it in Integrations → Invoices.')
      : null;
  } catch {
    return integrationAuth(
      'The iFirma faktura API key must be a hexadecimal key copied from iFirma. Update it in Integrations → Invoices.',
    );
  }
};

const documentBody = (
  input: z.infer<typeof invoiceDocumentSchema>,
): z.infer<typeof invoiceDocumentBodySchema> => {
  const envelope = invoiceDocumentEnvelopeSchema.safeParse(input);
  return envelope.success ? envelope.data.response : invoiceDocumentBodySchema.parse(input);
};

const documentItem = (
  input: z.infer<typeof invoiceDocumentSchema>,
) => {
  const body = documentBody(input);
  if (Array.isArray(body.Wynik)) return body.Wynik[0] ?? {};
  return body.Wynik ?? body;
};

const wasDelivered = (input: z.infer<typeof invoiceDocumentSchema>): boolean => {
  const body = documentBody(input);
  if (body.CzyWyslano === true) return true;
  if (Array.isArray(body.Wynik)) {
    return body.Wynik.some((item) => item.CzyWyslano === true);
  }
  return body.Wynik?.CzyWyslano === true;
};

export const createIfirmaInvoicing = (
  fetcher: typeof fetch = fetch,
  today: () => string = () => warsawCalendarDate(new Date().toISOString()),
): InvoicingPort => ({
  issueInvoice: async (input) => {
    const configError = invalidConfig(input.config);
    if (configError !== null) return err(configError);
    if (input.order.currency !== 'PLN') {
      return err(validation('iFirma domestic VAT invoices require an order ledger amount in PLN.'));
    }
    if (input.billing?.country !== undefined && input.billing.country !== 'PL') {
      return err(validation('iFirma domestic VAT invoices require a Polish billing address.'));
    }
    let createAttempted = false;
    let { providerInvoiceId } = input;
    try {
      const issueDate = today();
      if (providerInvoiceId === null) {
        createAttempted = true;
        const payload = JSON.stringify(ifirmaInvoicePayload(input, issueDate));
        const createResponse = await authenticatedFetch(
          fetcher,
          `${IFIRMA_BASE_URL}/fakturakraj.json`,
          input.config,
          { method: 'POST', redirect: 'manual' },
          payload,
        );
        const answer = readCreateAnswer(await createResponse.text());
        if (!createResponse.ok || (answer.code !== null && answer.code !== 0)) {
          if (!refusesCreation(createResponse.status, answer)) {
            await input.onProviderInvoiceCreateUncertain();
            return err(creationUncertain(answer.information));
          }
          return err(providerError(
            refusedCreationStatus(createResponse.status),
            answer.code,
            answer.information,
            input.vat.kind === 'exempt'
              ? 'issue the VAT-exempt invoice. Confirm in iFirma that this account is configured for exempt sales (nievatowiec) and that the legal basis is accepted'
              : 'issue the invoice',
          ));
        }
        if (answer.code !== 0 || answer.providerInvoiceId === null || answer.hasStrayCreationField) {
          await input.onProviderInvoiceCreateUncertain();
          return err(validation(
            'iFirma returned an invalid invoice-creation response. Verify the document in iFirma before taking further action.',
            { invoiceRefusal: 'provider_create_uncertain' },
          ));
        }
        providerInvoiceId = answer.providerInvoiceId;
        await input.onProviderInvoiceCreated(providerInvoiceId);
      }

      const documentResponse = await authenticatedFetch(
        fetcher,
        invoiceUrl(providerInvoiceId, 'json'),
        input.config,
      );
      const documentPayload: unknown = await documentResponse.json().catch(() => null);
      const providerDocumentResponse = providerResponseSchema.safeParse(documentPayload);
      if (!documentResponse.ok || (
        providerDocumentResponse.success &&
        providerDocumentResponse.data.response.Kod !== 0
      )) {
        return err(providerError(
          documentResponse.status,
          providerDocumentResponse.success ? providerDocumentResponse.data.response.Kod : null,
          providerDocumentResponse.success ? providerDocumentResponse.data.response.Informacja : undefined,
          'retrieve the issued invoice number',
        ));
      }
      const document = invoiceDocumentSchema.safeParse(documentPayload);
      const item = document.success ? documentItem(document.data) : null;
      const body = document.success ? documentBody(document.data) : null;
      const invoiceNumber = document.success
        ? body?.PelnyNumer ?? item?.PelnyNumer
        : undefined;
      if (invoiceNumber === undefined) {
        return err(validation('iFirma issued the invoice but did not return its assigned number. Open iFirma and verify the document.'));
      }
      return ok({
        providerInvoiceId,
        invoiceNumber,
        status: document.success && wasDelivered(document.data) ? 'delivered' : 'issued',
      });
    } catch {
      if (createAttempted && providerInvoiceId === null) {
        await input.onProviderInvoiceCreateUncertain().catch(() => undefined);
        return err(creationUncertain());
      }
      return err(unreachable('invoice issuance'));
    }
  },
  getInvoiceStatus: async (input) => {
    const configError = invalidConfig(input.config);
    if (configError !== null) return err(configError);
    try {
      const response = await authenticatedFetch(
        fetcher,
        invoiceUrl(input.providerInvoiceId, 'json'),
        input.config,
      );
      const payload: unknown = await response.json().catch(() => null);
      const providerResponse = providerResponseSchema.safeParse(payload);
      if (!response.ok || (providerResponse.success && providerResponse.data.response.Kod !== 0)) {
        return err(providerError(
          response.status,
          providerResponse.success ? providerResponse.data.response.Kod : null,
          providerResponse.success ? providerResponse.data.response.Informacja : undefined,
          'refresh the invoice status',
        ));
      }
      const parsed = invoiceDocumentSchema.safeParse(payload);
      return parsed.success
        ? ok(wasDelivered(parsed.data) ? 'delivered' : 'issued')
        : err(validation('iFirma returned an invalid invoice-status response.'));
    } catch {
      return err(unreachable('the status refresh'));
    }
  },
  downloadInvoice: async (input) => {
    const configError = invalidConfig(input.config);
    if (configError !== null) return err(configError);
    try {
      const url = invoiceUrl(input.providerInvoiceId, 'pdf');
      const response = await authenticatedFetch(
        fetcher,
        url,
        input.config,
        { headers: { accept: 'application/pdf' } },
      );
      if (!response.ok || !response.headers.get('content-type')?.toLowerCase().includes('application/pdf')) {
        return err(await responseError(response, 'retrieve the invoice PDF'));
      }
      return ok({
        content: new Uint8Array(await response.arrayBuffer()),
        contentType: 'application/pdf',
      });
    } catch {
      return err(unreachable('the PDF download'));
    }
  },
  testConnection: async ({ config }) => {
    const configError = invalidConfig(config);
    if (configError !== null) return err(configError);
    try {
      const response = await authenticatedFetch(fetcher, invoiceListUrl(today()), config);
      const payload: unknown = await response.json().catch(() => null);
      const providerResponse = providerResponseSchema.safeParse(payload);
      if (!response.ok || (providerResponse.success && providerResponse.data.response.Kod !== 0)) {
        return err(providerError(
          response.status,
          providerResponse.success ? providerResponse.data.response.Kod : null,
          providerResponse.success ? providerResponse.data.response.Informacja : undefined,
          'test the connection',
        ));
      }
      return providerResponse.success
        ? ok({ diagnostic: 'iFirma accepted the username and faktura API key.' })
        : err(validation('iFirma returned an invalid connection-test response.'));
    } catch {
      return err(unreachable('the connection test'));
    }
  },
});
