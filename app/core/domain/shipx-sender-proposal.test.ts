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

describe('the stored sender', () => {
  it('is absent, readable, or unreadable with a digest of the exact stored value', () => {
    expect(storedShipxSender(null)).toEqual({ state: 'absent' });
    const readable = storedShipxSender(sender);
    expect(readable).toMatchObject({ state: 'readable', sender });
    expect(storedShipxSender({ ...sender, extra: 'field' }).state).toBe('unreadable');
    expect(storedShipxSender({ ...sender, phone: 600000000 }).state).toBe('unreadable');
    expect(storedShipxSender('not an object').state).toBe('unreadable');
  });

  it('gives the same digest to the same value whatever its key order and another digest to any other value', () => {
    const reordered = Object.fromEntries(Object.entries(sender).reverse());
    const digestOf = (value: unknown) => {
      const stored = storedShipxSender(value);
      return stored.state === 'absent' ? null : stored.digest;
    };
    expect(digestOf(reordered)).toBe(digestOf(sender));
    expect(digestOf({ ...sender, city: 'Krakow' })).not.toBe(digestOf(sender));
    expect(digestOf({ broken: 1 })).not.toBe(digestOf({ broken: 2 }));
  });

  it('snapshots one row per field, blank for an unreadable value', () => {
    expect(shipxSenderSnapshot(storedShipxSender({ broken: true }))).toMatchObject({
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
    const left = shipxSenderSnapshot(storedShipxSender(before));
    const right = shipxSenderSnapshot(storedShipxSender(after));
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
    expect([...SHIPX_SENDER_EFFECT_FIELDS].sort()).toEqual(Object.keys(shipxSenderSnapshot(storedShipxSender(sender))).sort());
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
