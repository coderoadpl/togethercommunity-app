import { describe, expect, it } from 'vitest';

import { changeProposalAppliedLine, changeProposalSenderLines, effectOutsideSenderReview } from './change-proposal-output.js';

describe('changeProposalAppliedLine', () => {
  it.each([
    ['price.create', 'price-1', 'applied: price price-1'],
    ['price.deactivate', 'price-1', 'applied: price price-1'],
    ['product.create', 'product-1', 'applied: product product-1'],
    ['stock.adjust', 'product-1', 'applied: product product-1'],
    ['sales-link.update', 'link-1', 'applied: sales link link-1'],
    ['settings.update', null, 'applied: settings'],
    ['image.attach', 'image-1', 'applied: image-1'],
    ['product.update', null, 'applied'],
  ] as const)('labels the resource %s applied as it is', (operation, appliedResourceId, line) => {
    expect(changeProposalAppliedLine(operation, appliedResourceId)).toBe(line);
  });
});

const sender = {
  name: 'Studio Parcels', company: null, email: 'parcels@studio.example.org', phone: '600100200',
  street: 'Main', buildingNumber: '12/4', city: 'Warsaw', postCode: '00-950',
};

describe('changeProposalSenderLines', () => {
  it('prints all eight sender fields, now and after approval, each marked', () => {
    expect(changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender: { ...sender, phone: '600100300' } },
      effect: { senderDigest: { before: 'a', after: 'b' }, senderPhone: { before: '600100200', after: '600100300' } },
    })).toEqual([
      'InPost sender (now -> after approval):',
      '  name: "Studio Parcels" -> "Studio Parcels" (unchanged)',
      '  company: (no company) -> (no company) (unchanged)',
      '  e-mail: "parcels@studio.example.org" -> "parcels@studio.example.org" (unchanged)',
      '  phone: "600100200" -> "600100300" (changed)',
      '  street: "Main" -> "Main" (unchanged)',
      '  building number: "12/4" -> "12/4" (unchanged)',
      '  city: "Warsaw" -> "Warsaw" (unchanged)',
      '  post code: "00-950" -> "00-950" (unchanged)',
    ]);
  });

  it('prints a removal as removed fields and an unreadable stored sender in words', () => {
    const removal = changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender: null },
      effect: { senderState: { before: 'readable', after: 'absent' }, senderName: { before: 'Studio Parcels', after: null } },
    });
    expect(removal).toContain('  name: "Studio Parcels" -> (empty) (removed)');
    const replaced = changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender },
      effect: { senderState: { before: 'unreadable', after: 'readable' }, senderName: { before: null, after: 'Studio Parcels' } },
    });
    expect(replaced).toContain('  the stored sender could not be read when this was proposed; approving replaces it');
    expect(replaced).toContain('  name: (could not be read) -> "Studio Parcels" (replaced)');
    expect(replaced).toContain('  company: (could not be read) -> (no company) (replaced)');
  });

  it('prints a stored value with control, bidirectional and line separator characters as visible escapes, and has no review for another operation', () => {
    const lines = changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender },
      effect: { senderStreet: { before: 'Main\u001b[2J\u0085\u202eNorth\u2028Side\\', after: 'Main' } },
    });
    expect(lines).toContain('  street: "Main\\u{1b}[2J\\u{85}\\u{202e}North\\u{2028}Side\\\\" -> "Main" (changed)');
    expect((lines ?? []).join('\n')).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2028\u2029]/u);
    expect(changeProposalSenderLines({ operation: 'settings.update', status: 'pending', input: {}, effect: {} })).toBeNull();
  });

  it('escapes a double quote inside a value, so two changes that differ in where a quoted arrow sits print different lines', () => {
    const streetLine = (before: string, after: string) => (changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status: 'pending',
      input: { sender: { ...sender, street: after } },
      effect: { senderStreet: { before, after } },
    }) ?? []).find((line) => line.startsWith('  street: '));
    const first = streetLine('Main" -> "North', 'Side');
    const second = streetLine('Main', 'North" -> "Side');
    expect(first).toBe('  street: "Main\\" -> \\"North" -> "Side" (changed)');
    expect(second).toBe('  street: "Main" -> "North\\" -> \\"Side" (changed)');
    expect(first).not.toBe(second);
  });

  it('says that approving replaces an unreadable sender only while the proposal is pending', () => {
    const unreadable = (status: string) => changeProposalSenderLines({
      operation: 'shipx.set-sender',
      status,
      input: { sender },
      effect: { senderState: { before: 'unreadable', after: 'readable' }, senderName: { before: null, after: 'Studio Parcels' } },
    });
    expect(unreadable('pending')).toContain('  the stored sender could not be read when this was proposed; approving replaces it');
    for (const status of ['applied', 'rejected', 'stale', 'expired']) {
      expect(unreadable(status), status).toContain('  the stored sender could not be read when this was proposed');
      expect((unreadable(status) ?? []).join('\n'), status).not.toContain('approving replaces it');
    }
  });

  it('keeps every effect field outside the sender review', () => {
    expect(effectOutsideSenderReview({ senderPhone: { before: '1', after: '2' }, senderDigest: { before: 'a', after: 'b' }, giftWrap: { before: false, after: true } }))
      .toEqual({ giftWrap: { before: false, after: true } });
  });
});
