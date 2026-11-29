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
      input: { sender: null },
      effect: { senderState: { before: 'readable', after: 'absent' }, senderName: { before: 'Studio Parcels', after: null } },
    });
    expect(removal).toContain('  name: "Studio Parcels" -> (empty) (removed)');
    const replaced = changeProposalSenderLines({
      operation: 'shipx.set-sender',
      input: { sender },
      effect: { senderState: { before: 'unreadable', after: 'readable' }, senderName: { before: null, after: 'Studio Parcels' } },
    });
    expect(replaced).toContain('  the stored sender could not be read when this was proposed; approving replaces it');
    expect(replaced).toContain('  name: (could not be read) -> "Studio Parcels" (replaced)');
    expect(replaced).toContain('  company: (could not be read) -> (no company) (replaced)');
  });

  it('prints a terminal control character escaped, and has no review for another operation', () => {
    const lines = changeProposalSenderLines({ operation: 'shipx.set-sender', input: { sender: { ...sender, street: 'Main\u001b[2J' } }, effect: {} });
    expect(lines).toContain('  street: "Main\\u001b[2J" -> "Main\\u001b[2J" (unchanged)');
    expect(changeProposalSenderLines({ operation: 'settings.update', input: {}, effect: {} })).toBeNull();
  });

  it('keeps every effect field outside the sender review', () => {
    expect(effectOutsideSenderReview({ senderPhone: { before: '1', after: '2' }, senderDigest: { before: 'a', after: 'b' }, giftWrap: { before: false, after: true } }))
      .toEqual({ giftWrap: { before: false, after: true } });
  });
});
