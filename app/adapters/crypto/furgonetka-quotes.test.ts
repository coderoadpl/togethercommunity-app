import { expect, it } from 'vitest';
import { createFurgonetkaQuoteSigner } from './furgonetka-quotes.js';

it('authenticates a quote with a key and domain separate from its payload fingerprint', () => {
  const signer = createFurgonetkaQuoteSigner(Buffer.alloc(32, 1).toString('base64'));
  const rotated = createFurgonetkaQuoteSigner(Buffer.alloc(32, 2).toString('base64'));
  const message = 'example binding';
  const signature = signer.sign(message);
  expect(signer.verify(message, signature)).toBe(true);
  expect(signer.verify(message, signer.fingerprint(message))).toBe(false);
  expect(signer.verify(`${message}.`, signature)).toBe(false);
  expect(signer.verify(message, signature.slice(1))).toBe(false);
  expect(rotated.verify(message, signature)).toBe(false);
});
