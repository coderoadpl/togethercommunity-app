import { describe, expect, it } from 'vitest';

import {
  SHIPX_SENDER_EFFECT_FIELDS,
  SHIPX_SENDER_PHONE_MAX_LENGTH,
  shipxSenderReview,
  shipxSenderSettingsViewSchema,
  shipxSenderSnapshot,
  shipxSetSenderInputSchema,
  storedShipxSender,
} from './shipx-sender-proposal.js';

const sender = {
  name: 'Acme Studio', company: null, email: 'parcels@acme.example.test', phone: '600000000',
  street: 'Main', buildingNumber: '1', city: 'Warsaw', postCode: '00-001',
};

const parse = (input: unknown) => shipxSetSenderInputSchema.safeParse(input);

describe('the sender a key may propose', () => {
  it('accepts a whole sender, trims every value, defaults the company and stores the phone as its nine digits', () => {
    const parsed = parse({ sender: { ...sender, name: '  Acme Studio  ', phone: '+48 600 000 000', company: undefined } });
    expect(parsed.success && parsed.data).toEqual({ sender: { ...sender, phone: '600000000' } });
    expect(parse({ sender: { ...sender, phone: '0048600000000' } }).success && parse({ sender: { ...sender, phone: '0048600000000' } }).data)
      .toEqual({ sender });
  });

  it('accepts a removal and refuses a body without the sender', () => {
    expect(parse({ sender: null }).success).toBe(true);
    expect(parse({}).success).toBe(false);
    expect(parse({ sender: undefined }).success).toBe(false);
  });

  it('refuses an unknown property at the top and inside the sender', () => {
    expect(parse({ sender, production: { token: 'canary-token' } }).success).toBe(false);
    expect(parse({ sender: { ...sender, country: 'DE' } }).success).toBe(false);
    expect(parse({ sender, id: 'canary-id' }).success).toBe(false);
  });

  it.each(['name', 'company', 'email', 'street', 'buildingNumber', 'city', 'postCode', 'phone'] as const)(
    'refuses a line break, a control character and a bidirectional formatting character in %s',
    (field) => {
      const base = field === 'email' ? 'parcels@acme.example.test' : field === 'postCode' ? '00-001' : field === 'phone' ? '600000000' : 'Main';
      for (const injected of [`${base}\nSecond line`, `${base}\u0007`, `‮${base}`, `${base}⁦`, `${base}؜`]) {
        expect(parse({ sender: { ...sender, [field]: injected } }).success, JSON.stringify(injected)).toBe(false);
      }
    },
  );

  it.each(['name', 'street', 'city', 'company', 'buildingNumber'] as const)(
    'refuses both Unicode line separators inside %s and a tab or line break at either end instead of trimming it away',
    (field) => {
      for (const injected of ['Main\u2028Second', 'Main\u2029Second', '\tMain', 'Main\t', '\nMain', 'Main\n', '\rMain', 'Main\r']) {
        expect(parse({ sender: { ...sender, [field]: injected } }).success, JSON.stringify(injected)).toBe(false);
      }
      expect(parse({ sender: { ...sender, [field]: '  Main  ' } }).success).toBe(true);
    },
  );

  it.each(['name', 'street', 'city', 'company', 'buildingNumber'] as const)(
    'refuses an unpaired surrogate in %s and accepts a character outside the basic plane',
    (field) => {
      for (const injected of ['Main\uD800', '\uDC00Main', 'Ma\uDBFFin', 'Main\uDE00\uD83D']) {
        expect(parse({ sender: { ...sender, [field]: injected } }).success, JSON.stringify(injected)).toBe(false);
      }
      const astral = parse({ sender: { ...sender, [field]: 'Main \u{1F4E6}' } });
      expect(astral.success && astral.data.sender?.[field]).toBe('Main \u{1F4E6}');
    },
  );

  it('refuses a post code of the wrong shape and an e-mail that is not an address', () => {
    for (const postCode of ['00-0001', '00001', '0-0001', '00 001']) {
      expect(parse({ sender: { ...sender, postCode } }).success, postCode).toBe(false);
    }
    for (const email of ['parcels', 'parcels@', '@acme.example.test', 'parcels at acme.example.test']) {
      expect(parse({ sender: { ...sender, email } }).success, email).toBe(false);
    }
  });

  it('keeps the maximum lengths of the owner form and refuses a longer phone before reading its digits', () => {
    const longest = { ...sender, name: 'N'.repeat(100), company: 'C'.repeat(100), street: 'S'.repeat(100), buildingNumber: 'B'.repeat(20), city: 'W'.repeat(100) };
    expect(parse({ sender: longest }).success).toBe(true);
    for (const field of ['name', 'company', 'street', 'city'] as const) {
      expect(parse({ sender: { ...longest, [field]: 'X'.repeat(101) } }).success, field).toBe(false);
    }
    expect(parse({ sender: { ...longest, buildingNumber: 'B'.repeat(21) } }).success).toBe(false);
    expect(parse({ sender: { ...sender, email: `${'a'.repeat(190)}@example.test` } }).success).toBe(false);
    const padded = `+48 600 000 000${' '.repeat(SHIPX_SENDER_PHONE_MAX_LENGTH)}`;
    expect(parse({ sender: { ...sender, phone: padded } }).success).toBe(false);
    expect(parse({ sender: { ...sender, phone: '6'.repeat(SHIPX_SENDER_PHONE_MAX_LENGTH + 1) } }).success).toBe(false);
    expect(parse({ sender: { ...sender, phone: '600-000-00' } }).success).toBe(false);
  });
});

const stored = (value: unknown) => storedShipxSender(JSON.stringify(value));

describe('the stored sender', () => {
  it('is absent, readable, or unreadable with a digest of the exact stored text', () => {
    expect(storedShipxSender(null)).toEqual({ state: 'absent' });
    expect(stored(sender)).toMatchObject({ state: 'readable', sender });
    expect(stored({ ...sender, extra: 'field' }).state).toBe('unreadable');
    expect(stored({ ...sender, phone: 600000000 }).state).toBe('unreadable');
    expect(stored('not an object').state).toBe('unreadable');
    expect(storedShipxSender('{not json').state).toBe('unreadable');
  });

  it('treats a stored JSON null as unreadable with its own digest, never as absent', () => {
    const jsonNull = storedShipxSender('null');
    expect(jsonNull.state).toBe('unreadable');
    expect(jsonNull.state !== 'absent' && jsonNull.digest).toEqual(expect.any(String));
  });

  it('gives a different digest to two stored texts that decode to the same value', () => {
    const digestOf = (text: string) => {
      const read = storedShipxSender(text);
      return read.state === 'absent' ? null : read.digest;
    };
    expect(JSON.parse('{"name": 9007199254740993}')).toEqual(JSON.parse('{"name": 9007199254740992}'));
    expect(digestOf('{"name": 9007199254740993}')).not.toBe(digestOf('{"name": 9007199254740992}'));
    expect(digestOf(JSON.stringify(sender))).toBe(digestOf(JSON.stringify(sender)));
    expect(digestOf(JSON.stringify({ ...sender, city: 'Krakow' }))).not.toBe(digestOf(JSON.stringify(sender)));
  });

  it('snapshots one row per field, blank for an unreadable value', () => {
    expect(shipxSenderSnapshot(stored({ broken: true }))).toMatchObject({
      senderState: 'unreadable', senderName: null, senderPhone: null, senderCompany: null,
    });
    expect(shipxSenderSnapshot(storedShipxSender(null))).toEqual({
      senderState: 'absent', senderDigest: null, senderName: null, senderCompany: null, senderEmail: null, senderPhone: null,
      senderStreet: null, senderBuildingNumber: null, senderCity: null, senderPostCode: null,
    });
  });
});

describe('the owner review of a sender proposal', () => {
  const effectOf = (before: unknown, after: unknown) => {
    const left = shipxSenderSnapshot(before === null ? storedShipxSender(null) : stored(before));
    const right = shipxSenderSnapshot(after === null ? storedShipxSender(null) : stored(after));
    return Object.fromEntries(Object.keys(right).filter((field) => JSON.stringify(left[field]) !== JSON.stringify(right[field]))
      .map((field) => [field, { before: left[field] ?? null, after: right[field] ?? null }]));
  };

  it('marks each of the eight fields unchanged, set, changed or removed from the stored proposal alone', () => {
    const proposed = { ...sender, phone: '600000001', company: 'Acme' };
    const review = shipxSenderReview({ operation: 'shipx.set-sender', input: { sender: proposed }, effect: effectOf(sender, proposed) });
    expect(review?.proposed).toEqual(proposed);
    expect(review?.storedUnreadable).toBe(false);
    expect(review?.rows.map(({ field, change }) => [field, change])).toEqual([
      ['name', 'unchanged'], ['company', 'set'], ['email', 'unchanged'], ['phone', 'changed'],
      ['street', 'unchanged'], ['buildingNumber', 'unchanged'], ['city', 'unchanged'], ['postCode', 'unchanged'],
    ]);
    expect(review?.rows.find((row) => row.field === 'phone')).toMatchObject({ before: '600000000', after: '600000001' });
  });

  it('shows a removal field by field and a replacement of an unreadable sender in words', () => {
    const removal = shipxSenderReview({ operation: 'shipx.set-sender', input: { sender: null }, effect: effectOf(sender, null) });
    expect(removal?.rows.filter((row) => row.change === 'removed').map((row) => row.field)).toEqual(['name', 'email', 'phone', 'street', 'buildingNumber', 'city', 'postCode']);
    expect(removal?.rows.find((row) => row.field === 'company')?.change).toBe('unchanged');
    const replaced = shipxSenderReview({ operation: 'shipx.set-sender', input: { sender }, effect: effectOf({ broken: true }, sender) });
    expect(replaced).toMatchObject({ storedBefore: 'unreadable', storedUnreadable: true });
    expect(replaced?.rows.every((row) => row.change === 'set' || row.field === 'company')).toBe(true);
  });

  it('lists every effect field a sender proposal can store, so the review accounts for each of them', () => {
    const effect = effectOf({ broken: true }, { ...sender, company: 'Acme' });
    expect(Object.keys(effect).every((field) => SHIPX_SENDER_EFFECT_FIELDS.includes(field))).toBe(true);
    expect([...SHIPX_SENDER_EFFECT_FIELDS].sort()).toEqual(Object.keys(shipxSenderSnapshot(stored(sender))).sort());
  });

  it('has no review for another operation', () => {
    expect(shipxSenderReview({ operation: 'settings.update', input: {}, effect: {} })).toBeNull();
  });
});

describe('the narrow sender read', () => {
  it('holds exactly the sender and a configured flag per connection', () => {
    const view = { sender, connections: { sandbox: { configured: true }, production: { configured: false } } };
    expect(shipxSenderSettingsViewSchema.parse(view)).toEqual(view);
    expect(shipxSenderSettingsViewSchema.safeParse({ ...view, sandbox: { token: null } }).success).toBe(false);
    expect(shipxSenderSettingsViewSchema.safeParse({ ...view, connections: { ...view.connections, production: { configured: true, maskedPreview: '1234' } } }).success).toBe(false);
  });
});
