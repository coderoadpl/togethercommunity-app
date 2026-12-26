import { afterEach, describe, expect, it, vi } from 'vitest';

import { lineInvoicePositions, type InvoiceVatTreatment } from '#core/domain/index.js';
import type { InvoicingPort } from '#core/server/index.js';

import {
  createIfirmaInvoicing,
  hasStrayCreationField,
  ifirmaAuthenticationHeader,
  ifirmaInvoicePayload,
} from './ifirma.js';

const input: Parameters<InvoicingPort['issueInvoice']>[0] = {
  order: {
    mode: 'live',
    id: 'order-1',
    tenantId: 'tenant-1',
    memberId: 'member-1',
    productId: 'product-1',
    priceId: null,
    kind: 'one_time',
    status: 'paid',
    amountCents: 7900,
    currency: 'PLN',
    provider: 'stripe',
    providerObjectIds: {},
    couponId: 'coupon-1',
    discountCents: 2000,
    billing: {
      nip: '5555555555',
      companyName: 'Acme sp. z o.o.',
      address: '1 Simple St',
      postalCode: '00-001',
      city: 'Warsaw',
      country: 'PL',
    },
    createdAt: '2026-07-27T10:00:00.000Z',
  },
  billing: {
    nip: '5555555555',
    companyName: 'Acme sp. z o.o.',
    address: '1 Simple St',
    postalCode: '00-001',
    city: 'Warsaw',
    country: 'PL',
  },
  productName: 'Course',
  vat: { kind: 'rate', percent: 23 },
  providerInvoiceId: null,
  onProviderInvoiceCreateUncertain: async () => undefined,
  onProviderInvoiceCreated: async () => undefined,
  config: {
    invoiceApiKey: 'EAB0D8ACF3308F3B',
    username: 'owner@example.com',
  },
};

describe('ifirmaAuthenticationHeader', () => {
  it('signs the exact URL, username, named key and body with HMAC-SHA1', () => {
    expect(
      ifirmaAuthenticationHeader(
        'https://www.ifirma.pl/iapi/fakturakraj.json',
        input.config,
        '{}',
      ),
    ).toBe(
      'IAPIS user=owner@example.com, hmac-sha1=070eb461129a0f137d5558326e8e566eccb7405b',
    );
  });

  it('decodes the displayed hexadecimal key into bytes before signing', () => {
    expect(
      ifirmaAuthenticationHeader('222222', {
        invoiceApiKey: '111111',
        username: '',
      }).split('hmac-sha1=')[1],
    ).toBe('c25ce929c09581cfbd1324f54a16a6190b49cdd0');
  });

  it('excludes query parameters from the signed URL', () => {
    expect(
      ifirmaAuthenticationHeader(
        'https://www.ifirma.pl/iapi/faktury.json?dataOd=2026-07-27&dataDo=2026-07-27',
        input.config,
      ),
    ).toBe(
      ifirmaAuthenticationHeader(
        'https://www.ifirma.pl/iapi/faktury.json',
        input.config,
      ),
    );
  });
});

describe('ifirmaInvoicePayload', () => {
  const laterIssueDate = '2027-01-15';

  it('dates the sale of an order paid after it was created by its payment time', () => {
    expect(ifirmaInvoicePayload({ ...input, order: { ...input.order, paidAt: '2026-08-03T09:00:00.000Z' } }, laterIssueDate))
      .toMatchObject({ DataSprzedazy: '2026-08-03', DataWystawienia: laterIssueDate });
  });

  it.each([
    { paidAt: '2026-07-31T21:59:59.999Z', saleDate: '2026-07-31' },
    { paidAt: '2026-07-31T22:30:00.000Z', saleDate: '2026-08-01' },
    { paidAt: '2026-11-30T22:30:00.000Z', saleDate: '2026-11-30' },
    { paidAt: '2026-11-30T23:30:00.000Z', saleDate: '2026-12-01' },
    { paidAt: '2026-12-31T23:30:00.000Z', saleDate: '2027-01-01' },
  ])('dates a sale paid at $paidAt by the Warsaw calendar as $saleDate', ({ paidAt, saleDate }) => {
    expect(ifirmaInvoicePayload({ ...input, order: { ...input.order, paidAt } }, laterIssueDate))
      .toMatchObject({ DataSprzedazy: saleDate, DataWystawienia: laterIssueDate });
  });

  it('dates the sale of an order without a payment time by the Warsaw day it was created', () => {
    expect(ifirmaInvoicePayload({ ...input, order: { ...input.order, createdAt: '2026-07-31T22:30:00.000Z' } }, laterIssueDate))
      .toMatchObject({ DataSprzedazy: '2026-08-01', DataWystawienia: laterIssueDate });
  });

  it('maps the fiscal buyer and coupon-discounted ledger amount', () => {
    expect(ifirmaInvoicePayload(input, '2026-07-27')).toMatchObject({
      Zaplacono: 79,
      ZaplaconoNaDokumencie: 79,
      LiczOd: 'BRT',
      DataWystawienia: '2026-07-27',
      DataSprzedazy: '2026-07-27',
      Pozycje: [
        {
          NazwaPelna: 'Course (coupon discount: PLN 20.00)',
          CenaJednostkowa: 79,
          StawkaVat: 0.23,
        },
      ],
      Kontrahent: {
        Nazwa: 'Acme sp. z o.o.',
        NIP: '5555555555',
        Ulica: '1 Simple St',
        KodPocztowy: '00-001',
        Miejscowosc: 'Warsaw',
        KodKraju: 'PL',
        OsobaFizyczna: false,
      },
    });
  });

  it('creates an individual retail buyer without a NIP for automatic B2C issuance', () => {
    expect(ifirmaInvoicePayload({ ...input, billing: null }, '2026-07-27')).toMatchObject({
      Kontrahent: {
        Nazwa: 'Klient detaliczny',
        NIP: null,
        OsobaFizyczna: true,
      },
    });
  });

  it('preserves country and postcode from a partial consumer billing snapshot', () => {
    const retailBuyer = ifirmaInvoicePayload({ ...input, billing: null }, '2026-07-27').Kontrahent;
    const payload = ifirmaInvoicePayload({
      ...input,
      billing: { nip: null, companyName: '', address: '', postalCode: '00-123', city: '', country: 'PL' },
    }, '2026-07-27');

    expect(payload.Kontrahent).toEqual({ ...retailBuyer, KodPocztowy: '00-123' });
  });

  it('preserves every collected consumer billing field without requiring a NIP', () => {
    expect(ifirmaInvoicePayload({
      ...input,
      billing: { nip: null, companyName: 'John Smith', address: '2 Test St', postalCode: '00-123', city: 'Warsaw', country: 'PL' },
    }, '2026-07-27').Kontrahent).toMatchObject({
      Nazwa: 'John Smith', NIP: null, Ulica: '2 Test St', KodPocztowy: '00-123',
      Miejscowosc: 'Warsaw', KodKraju: 'PL', OsobaFizyczna: true,
    });
  });

  it('maps an exempt position and mirrors its basis in notes', () => {
    const payload = ifirmaInvoicePayload({
      ...input,
      vat: { kind: 'exempt', basisKind: 'art_113_1', basis: 'art. 113 ust. 1' },
    }, '2026-07-27');

    expect(payload).toMatchObject({
      Zaplacono: 79,
      ZaplaconoNaDokumencie: 79,
      Uwagi: 'Zwolnienie z VAT: art. 113 ust. 1',
      Pozycje: [{
        StawkaVat: null,
        TypStawkiVat: 'ZW',
        PodstawaPrawna: 'art. 113 ust. 1',
        NazwaPelna: 'Course (coupon discount: PLN 20.00)',
      }],
    });
    expect(payload.Pozycje[0]).not.toHaveProperty('PKWiU');
  });
});

describe('hasStrayCreationField', () => {
  it.each([
    ['{"response":{"Kod":201,"Informacja":null},"Identyfikator":77}'],
    ['{"Kod":0,"response":{"Kod":201}}'],
    ['{"response":{"Kod":201,"Wynik":{"Identyfikator":77}}}'],
    ['{"response":{"Kod":201,"Wynik":[{"Identyfikator":77}]}}'],
    ['{"response":{"Kod":201,"Identyfikator":77,"Identyfikator":null}}'],
    ['{"response":{"Kod":0,"Kod":201}}'],
    ['{"response":{"Kod":0,"Identyfikator":77},"response":{"Kod":201}}'],
    ['{"response":{"Kod":0,"\\u004bod":201}}'],
    ['{"response":{"Kod":201,"IDENTYFIKATOR" : 77}}'],
    ['{"response":{"kod":0}}'],
    ['{"response":{"Kod":201,"__proto__":{"Kod":0}}}'],
    ['{"Response":{"Kod":0}}'],
    ['{"response":[{"Kod":0,"Identyfikator":77}]}'],
    ['[{"response":{"Kod":0,"Identyfikator":77}}]'],
    [JSON.stringify('{"response":{"Kod":0,"Identyfikator":77}}')],
    ['\uFFFD{"response":{"Kod":0,"Identyfikator":77}}'],
    ['\uFFFD"{"response":{"\\u004bod":0}}'],
    ['\uFFFD{"response":{"K\uFFFDod":0}}'],
    [[...'\uFFFD{"Kod":0}'].join('\0')],
    ['[{"response":{"Kod"'],
  ])('finds a repeated, misplaced or unreadable field in %j', (text) => {
    expect(hasStrayCreationField(text)).toBe(true);
  });

  it.each([
    ['{"response":{"Kod":0,"Identyfikator":77,"Informacja":null}}'],
    ['{"response":{"\\u004bod":201}}'],
    ['{"response":{"Kod":201,"Informacja":"Kod"}}'],
    ['{"response":{"Kod":201,"Informacja":"Set \\"Kod\\": 0 and \\"Identyfikator\\": 77"}}'],
    ['{"response":{"Kod":201,"KodKraju":"PL","IdentyfikatorKlienta":7,"Wynik":{"PelnyNumer":null}}}'],
    ['{"message":"Bad Request"}'],
    ['"Bad Request"'],
    ['null'],
    ['400'],
    [''],
    ['Kod and Identyfikator are missing'],
    ['\uFFFD{"message":"Bad Request"}'],
    ['<html class="error"><body>Bad Request: Kod</body></html>'],
  ])('finds none in %j', (text) => {
    expect(hasStrayCreationField(text)).toBe(false);
  });
});

describe('createIfirmaInvoicing', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    { now: '2026-07-31T21:30:00.000Z', issueDate: '2026-07-31' },
    { now: '2026-07-31T22:31:00.000Z', issueDate: '2026-08-01' },
    { now: '2026-11-30T23:31:00.000Z', issueDate: '2026-12-01' },
  ])('issues an invoice requested at $now with the Warsaw issue date $issueDate', async ({ now, issueDate }) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });
    const bodies: unknown[] = [];
    const fetcher: typeof fetch = async (_url, init) => {
      if (init?.method === 'POST') bodies.push(await new Response(init.body).json());
      return Response.json({ response: { Kod: 0, Identyfikator: '1244512', PelnyNumer: 'FV/12/2026' } });
    };

    expect(await createIfirmaInvoicing(fetcher).issueInvoice({ ...input, order: { ...input.order, paidAt: now } })).toMatchObject({ ok: true });

    expect(bodies).toEqual([expect.objectContaining({ DataWystawienia: issueDate, DataSprzedazy: issueDate })]);
  });

  it('checkpoints a created invoice and resolves its number through the direct document endpoint', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const checkpoints: string[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      if (calls.length === 1) {
        return Response.json({
          response: { Kod: 0, Informacja: 'Invoice added successfully.', Identyfikator: '1244512' },
        });
      }
      if (calls.length === 2) {
        return Response.json({
          response: {
            Kod: 0,
            Informacja: '',
            Wynik: [{ FakturaId: 1244512, PelnyNumer: 'FV/12/2026', CzyWyslano: false }],
          },
        });
      }
      throw new Error('unexpected request');
    };

    expect(await createIfirmaInvoicing(fetcher, () => '2026-07-27').issueInvoice({
      ...input,
      onProviderInvoiceCreated: async (id) => {
        checkpoints.push(id);
      },
    })).toEqual({
      ok: true,
      value: {
        providerInvoiceId: '1244512',
        invoiceNumber: 'FV/12/2026',
        status: 'issued',
      },
    });
    expect(checkpoints).toEqual(['1244512']);
    expect(calls.map(({ url }) => url)).toEqual([
      'https://www.ifirma.pl/iapi/fakturakraj.json',
      'https://www.ifirma.pl/iapi/fakturakraj/1244512.json',
    ]);
    expect(calls.every(({ init }) => {
      const headers = new Headers(init?.headers);
      return headers.get('Authentication')?.startsWith('IAPIS user=owner@example.com, hmac-sha1=');
    })).toBe(true);
  });

  it.each([
    { name: 'null information', extra: { Informacja: null } },
    { name: 'information of another type', extra: { Informacja: { text: 'created' } } },
    { name: 'no information', extra: {} },
  ])('confirms a creation answered with $name', async ({ extra }) => {
    const checkpoints: string[] = [];
    const fetcher: typeof fetch = async (_url, init) => Response.json(init?.method === 'POST'
      ? { response: { Kod: 0, Identyfikator: 77, ...extra } }
      : { response: { Kod: 0, PelnyNumer: 'FV/12/2026' } });

    expect(await createIfirmaInvoicing(fetcher).issueInvoice({
      ...input,
      onProviderInvoiceCreated: async (id) => { checkpoints.push(id); },
    })).toMatchObject({ ok: true, value: { providerInvoiceId: '77', invoiceNumber: 'FV/12/2026' } });
    expect(checkpoints).toEqual(['77']);
  });

  it('resumes from a checkpoint without creating another fiscal document', async () => {
    const calls: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      calls.push(String(url));
      return Response.json({
        response: { Kod: 0, PelnyNumer: 'FV/12/2026', CzyWyslano: true },
      });
    };

    expect(await createIfirmaInvoicing(fetcher).issueInvoice({
      ...input,
      providerInvoiceId: '1244512',
    })).toMatchObject({
      ok: true,
      value: { providerInvoiceId: '1244512', status: 'delivered' },
    });
    expect(calls).toEqual(['https://www.ifirma.pl/iapi/fakturakraj/1244512.json']);
  });

  it('downloads authenticated PDF bytes through the port', async () => {
    const fetcher: typeof fetch = async () =>
      new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } });
    const downloaded = await createIfirmaInvoicing(fetcher).downloadInvoice({
      providerInvoiceId: '1244512',
      config: input.config,
    });
    expect(downloaded.ok).toBe(true);
    if (downloaded.ok) expect(new TextDecoder().decode(downloaded.value.content)).toBe('%PDF-1.7');
  });

  it.each([
    { code: 403, expected: 'integration_auth' },
    { code: 201, expected: 'validation' },
    { code: 100, expected: 'integration_unavailable' },
  ])('maps iFirma response code $code to $expected', async ({ code, expected }) => {
    const fetcher: typeof fetch = async () =>
      Response.json({ response: { Kod: code, Informacja: 'provider detail' } });

    expect(await createIfirmaInvoicing(fetcher, () => '2026-07-27').issueInvoice(input)).toMatchObject({
      ok: false,
      error: { code: expected },
    });
  });

  it('marks a successful but malformed create response as uncertain', async () => {
    let uncertain = 0;
    const fetcher: typeof fetch = async () =>
      Response.json({ response: { Kod: 0, Informacja: 'created' } });
    expect(await createIfirmaInvoicing(fetcher).issueInvoice({
      ...input,
      onProviderInvoiceCreateUncertain: async () => {
        uncertain += 1;
      },
    })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(uncertain).toBe(1);
  });

  it('maps network failures to integration_unavailable', async () => {
    const fetcher: typeof fetch = async () => {
      throw new Error('offline');
    };
    expect(await createIfirmaInvoicing(fetcher, () => '2026-07-27').issueInvoice(input)).toMatchObject({
      ok: false,
      error: {
        code: 'integration_unavailable',
        message: 'iFirma may have created this invoice, but its answer did not confirm it. Verify the document in iFirma before taking further action.',
        details: { invoiceRefusal: 'provider_create_uncertain' },
      },
    });
  });

  it('keeps a lost document read retryable once iFirma returned the identifier', async () => {
    let uncertain = 0;
    const fetcher: typeof fetch = async (_url, init) => {
      if (init?.method === 'POST') return Response.json({ response: { Kod: 0, Identyfikator: 77 } });
      throw new Error('offline');
    };
    const issued = await createIfirmaInvoicing(fetcher, () => '2026-07-27').issueInvoice({
      ...input,
      onProviderInvoiceCreateUncertain: async () => {
        uncertain += 1;
      },
    });
    expect(issued).toEqual({
      ok: false,
      error: { code: 'integration_unavailable', message: 'iFirma is unreachable. Retry invoice issuance.' },
    });
    expect(uncertain).toBe(0);
  });

  it('does not report an unknown creation when storing the confirmed identifier fails', async () => {
    const markUncertain = vi.fn().mockResolvedValue(undefined);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ response: { Kod: 0, Identyfikator: 77 } }));
    expect(await createIfirmaInvoicing(fetcher).issueInvoice({
      ...input,
      onProviderInvoiceCreateUncertain: markUncertain,
      onProviderInvoiceCreated: async () => { throw new Error('The database is offline'); },
    })).toEqual({
      ok: false,
      error: { code: 'integration_unavailable', message: 'iFirma is unreachable. Retry invoice issuance.' },
    });
    expect(markUncertain).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed API keys as credentials without making a request', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls += 1;
      return Response.json({ response: { Kod: 0, Informacja: '', Wynik: [] } });
    };

    expect(await createIfirmaInvoicing(fetcher).testConnection({
      config: { ...input.config, invoiceApiKey: 'not-hex' },
    })).toMatchObject({
      ok: false,
      error: { code: 'integration_auth' },
    });
    expect(calls).toBe(0);
  });

  it('rejects non-PLN orders before creating a domestic invoice', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls += 1;
      return Response.json({});
    };

    expect(await createIfirmaInvoicing(fetcher).issueInvoice({
      ...input,
      order: { ...input.order, currency: 'EUR' },
    })).toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
    expect(calls).toBe(0);
  });

  it('rejects non-Polish billing data before creating a domestic invoice', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls += 1;
      return Response.json({});
    };
    if (input.billing === null) throw new Error('test billing is required');
    expect(await createIfirmaInvoicing(fetcher).issueInvoice({
      ...input,
      billing: { ...input.billing, country: 'DE' },
    })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(calls).toBe(0);
  });

  it('tests credentials with an authenticated read-only invoice-list request', async () => {
    const fetcher: typeof fetch = async () =>
      Response.json({ response: { Kod: 0, Informacja: '', Wynik: [] } });

    expect(await createIfirmaInvoicing(fetcher, () => '2026-07-27').testConnection({
      config: input.config,
    })).toEqual({
      ok: true,
      value: { diagnostic: 'iFirma accepted the username and faktura API key.' },
    });
  });

  it.each([
    { now: '2026-12-31T22:59:00.000Z', day: '2026-12-31' },
    { now: '2026-12-31T23:01:00.000Z', day: '2027-01-01' },
    { now: '2026-07-31T21:59:00.000Z', day: '2026-07-31' },
    { now: '2026-07-31T22:01:00.000Z', day: '2026-08-01' },
  ])('requests the invoice list at $now for $day, the issue date of an invoice created then', async ({ now, day }) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });
    const listUrls: string[] = [];
    const bodies: unknown[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      if (String(url).includes('/faktury.json')) listUrls.push(String(url));
      if (init?.method === 'POST') bodies.push(await new Response(init.body).json());
      return Response.json({ response: { Kod: 0, Identyfikator: '1244512', PelnyNumer: 'FV/12/2026' } });
    };
    const invoicing = createIfirmaInvoicing(fetcher);

    expect(await invoicing.issueInvoice(input)).toMatchObject({ ok: true });
    expect(await invoicing.testConnection({ config: input.config })).toMatchObject({ ok: true });

    expect(bodies).toEqual([expect.objectContaining({ DataWystawienia: day, DataSprzedazy: '2026-07-27' })]);
    expect(listUrls).toEqual([`https://www.ifirma.pl/iapi/faktury.json?dataOd=${day}&dataDo=${day}`]);
  });
});

it('sends one iFirma position per mixed-rate line', () => {
  const payload = ifirmaInvoicePayload({ ...input, order: { ...input.order, amountCents: 22800 }, positions: [
    { name: 'Printed material', grossCents: 10500, netCents: 10000, vatCents: 500, vat: { kind: 'rate', percent: 5 } },
    { name: 'Download', grossCents: 12300, netCents: 10000, vatCents: 2300, vat: { kind: 'rate', percent: 23 } },
  ] }, '2026-10-08');
  expect(payload.Pozycje).toEqual([
    { StawkaVat: 0.05, Ilosc: 1, CenaJednostkowa: 105, NazwaPelna: 'Printed material', Jednostka: 'szt.', PKWiU: '', TypStawkiVat: 'PRC' },
    { StawkaVat: 0.23, Ilosc: 1, CenaJednostkowa: 123, NazwaPelna: 'Download', Jednostka: 'szt.', PKWiU: '', TypStawkiVat: 'PRC' },
  ]);
  expect(payload.Zaplacono).toBe(228);
});

it('sends the shipping fee as one more iFirma position without new payload fields', () => {
  const payload = ifirmaInvoicePayload({ ...input, order: { ...input.order, amountCents: 6399 }, positions: [
    { name: 'Printed accessory', grossCents: 4900, netCents: 4667, vatCents: 233, vat: { kind: 'rate', percent: 5 } },
    { name: 'Parcel locker', grossCents: 1499, netCents: 1219, vatCents: 280, vat: { kind: 'rate', percent: 23 } },
  ] }, '2026-11-05');
  expect(payload.Pozycje).toEqual([
    { StawkaVat: 0.05, Ilosc: 1, CenaJednostkowa: 49, NazwaPelna: 'Printed accessory', Jednostka: 'szt.', PKWiU: '', TypStawkiVat: 'PRC' },
    { StawkaVat: 0.23, Ilosc: 1, CenaJednostkowa: 14.99, NazwaPelna: 'Parcel locker', Jednostka: 'szt.', PKWiU: '', TypStawkiVat: 'PRC' },
  ]);
  expect(payload.Zaplacono).toBe(63.99);
});

it('sends the quantity and the unit gross of multi-unit iFirma positions', () => {
  const payload = ifirmaInvoicePayload({ ...input, order: { ...input.order, amountCents: 10001 }, positions: [
    { name: 'Poster', quantity: 2, grossCents: 6666, netCents: 5420, vatCents: 1246, vat: { kind: 'rate', percent: 23 } },
    { name: 'Poster', grossCents: 3335, netCents: 2711, vatCents: 624, vat: { kind: 'rate', percent: 23 } },
    { name: 'Workshop', quantity: 3, grossCents: 9000, netCents: 9000, vatCents: 0, vat: { kind: 'exempt', basisKind: 'art_113_1', basis: 'art. 113 ust. 1' } },
  ] }, '2026-11-15');
  expect(payload.Pozycje).toEqual([
    { StawkaVat: 0.23, Ilosc: 2, CenaJednostkowa: 33.33, NazwaPelna: 'Poster', Jednostka: 'szt.', PKWiU: '', TypStawkiVat: 'PRC' },
    { StawkaVat: 0.23, Ilosc: 1, CenaJednostkowa: 33.35, NazwaPelna: 'Poster', Jednostka: 'szt.', PKWiU: '', TypStawkiVat: 'PRC' },
    { StawkaVat: null, Ilosc: 3, CenaJednostkowa: 30, NazwaPelna: 'Workshop', Jednostka: 'szt.', TypStawkiVat: 'ZW', PodstawaPrawna: 'art. 113 ust. 1' },
  ]);
});

it('sends whole-grosz unit gross prices that multiply back to every position gross', () => {
  const treatments: InvoiceVatTreatment[] = [
    { kind: 'rate', percent: 5 },
    { kind: 'rate', percent: 8 },
    { kind: 'rate', percent: 23 },
    { kind: 'exempt', basisKind: 'art_113_1', basis: 'art. 113 ust. 1' },
  ];
  for (const vat of treatments) {
    for (let quantity = 1; quantity <= 99; quantity += 1) {
      for (const grossCents of [1, 99, 300, 7999, 9999, 10001, 123457]) {
        const positions = lineInvoicePositions({ name: 'Item', quantity, grossCents, vat });
        const payload = ifirmaInvoicePayload({ ...input, order: { ...input.order, amountCents: grossCents }, positions }, '2026-11-15');
        const label = `${String(grossCents)} x ${String(quantity)}`;
        const unitCents = payload.Pozycje.map((position) => Math.round(position.CenaJednostkowa * 100));
        payload.Pozycje.forEach((position, index) => {
          expect(Math.abs(position.CenaJednostkowa * 100 - (unitCents[index] ?? 0)), label).toBeLessThan(1e-6);
          expect(position.Ilosc * (unitCents[index] ?? 0), label).toBe(positions[index]?.grossCents);
        });
        expect(payload.Pozycje.reduce((total, position, index) => total + position.Ilosc * (unitCents[index] ?? 0), 0), label).toBe(grossCents);
        expect(payload.LiczOd).toBe('BRT');
        expect(payload.Zaplacono * 100, label).toBeCloseTo(grossCents, 6);
      }
    }
  }
});
