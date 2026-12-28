import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const document = readFileSync(new URL('../docs/custom-domains.md', import.meta.url), 'utf8');

describe('manual custom-domain approval instructions', () => {
  it('pins approval to both the confirmed workspace and attachment identity', () => {
    const statement = document.match(/WITH approved AS \([\s\S]*?FROM assigned;/u)?.[0];
    expect(statement).toBeDefined();
    expect(statement).toContain("WHERE tenant_id = 'tenant-acme' AND id = 'domain-attachment-id'");
    expect(statement).toContain("AND domain = 'shop.example.net'");
    expect(statement).toContain("AND provider = 'manual' AND verified = false");
  });

  it('warns operators about reservation expiry and confirms a replacement again', () => {
    expect(document).toContain('Approve within its 14-day reservation period');
    expect(document).toContain('confirm the new workspace and attachment id again');
  });
});
