import { describe, expect, it } from 'vitest';

import { safeErrorMessage, safeLogMessage, safeProviderLogMessage, serializeErrorChain, webhookLogIdentifier } from './log-safety.js';

describe('webhookLogIdentifier', () => {
  it('keeps ordinary identifiers byte-identical and replaces multiline or control-bearing values with one constant', () => {
    expect(webhookLogIdentifier('evt_Ordinary123')).toBe('evt_Ordinary123');
    expect(webhookLogIdentifier('charge.refunded', 'type')).toBe('charge.refunded');
    for (const id of ['evt_line\nbreak', 'evt_control\u001b']) {
      const marker = `[stripe-webhook] event=${webhookLogIdentifier(id)}`;
      expect(marker).toBe('[stripe-webhook] event=invalid');
      expect(marker.split('\n')).toHaveLength(1);
    }
  });
});

describe('safeErrorMessage', () => {
  it('keeps the Drizzle SQL text while removing query parameters', () => {
    const error = new Error(
      'Failed query: insert into "session" ("token") values ($1)\nparams: session-secret',
    );

    expect(safeErrorMessage(error)).toBe(
      'Failed query: insert into "session" ("token") values ($1)',
    );
  });

  it('keeps a plain error message', () => {
    expect(safeErrorMessage(new Error('Database unavailable'))).toBe('Database unavailable');
  });

  it.each(['secret string', undefined])('hides non-Error values', (value) => {
    expect(safeErrorMessage(value)).toBe('Unknown error');
  });

  it('removes parameters from an included nested cause message', () => {
    const cause = new Error(
      'Failed query: insert into "verification" ("value") values ($1)\nparams: verification-secret',
    );
    const error = new Error(`Could not create verification: ${cause.message}`, { cause });

    expect(safeErrorMessage(error)).toBe(
      'Could not create verification: Failed query: insert into "verification" ("value") values ($1)',
    );
  });
});

describe('safeLogMessage', () => {
  it('redacts OAuth authorization codes, access tokens and client secrets', () => {
    const code = `tc_ac_${'a'.repeat(43)}`;
    const token = `tc_at_${'_'.repeat(42)}-`;
    const secret = `tc_sc_${'Z9'.repeat(21)}x`;
    expect(safeLogMessage(`code=${code} token=${token} client_secret=${secret} scope=openid`))
      .toBe('code=[oauth credential] token=[oauth credential] client_secret=[oauth credential] scope=openid');
    expect(serializeErrorChain(new Error(`Bearer ${token}`))).not.toContain(token);
    expect(serializeErrorChain(new Error(`secret ${secret}`))).not.toContain(secret);
  });

  it('removes query parameters from an already formatted message', () => {
    expect(safeLogMessage(
      '[email-outbox] failed: Failed query: insert into "email_outbox" values ($1)\nparams: magic-link',
    )).toBe('[email-outbox] failed: Failed query: insert into "email_outbox" values ($1)');
  });

  it('keeps a message without query parameters', () => {
    expect(safeLogMessage('[email-outbox] failed: timeout')).toBe('[email-outbox] failed: timeout');
  });
});

describe('serializeErrorChain', () => {
  it('preserves nested Postgres diagnostics while removing query parameters', () => {
    const postgres = Object.assign(new Error('Connection terminated'), {
      code: '57P01', detail: 'Server shut down', routine: 'ProcessInterrupts',
    });
    const query = new Error('Failed query: select id from tenant_domains\nparams: private-value', { cause: postgres });
    const serialized = serializeErrorChain(new Error('Enrollment failed', { cause: query }));
    expect(JSON.parse(serialized)).toEqual([
      { name: 'Error', message: 'Enrollment failed' },
      { name: 'Error', message: 'Failed query: select id from tenant_domains' },
      { name: 'Error', message: 'Connection terminated', code: '57P01', routine: 'ProcessInterrupts' },
    ]);
    expect(serialized).not.toContain('private-value');
  });

  it.each([
    {
      message: 'duplicate key value violates unique constraint "members_tenant_email_key"',
      code: '23505',
      detail: 'Key (tenant_id, email)=(tenant-acme, buyer@example.com) already exists.',
      routine: '_bt_check_unique',
    },
    {
      message: 'new row for relation "email_outbox" violates check constraint "payload_check"',
      code: '23514',
      detail: 'Failing row contains (buyer@example.com, Billing address, https://acme.example.com/sign-in?token=private-token).',
      routine: 'ExecConstraints',
    },
  ])('omits row values from PostgreSQL $code details in nested causes', ({ message, code, detail, routine }) => {
    const postgres = Object.assign(new Error(message), { code, detail, routine });
    const serialized = serializeErrorChain(new Error('Enrollment failed', { cause: postgres }));

    expect(JSON.parse(serialized)).toEqual([
      { name: 'Error', message: 'Enrollment failed' },
      { name: 'Error', message, code, routine },
    ]);
    expect(serialized).not.toContain(detail);
    expect(serialized).not.toContain('buyer@example.com');
    expect(serialized).not.toContain('Billing address');
    expect(serialized).not.toContain('private-token');
  });

  it('terminates circular causes and handles unknown values', () => {
    const error = new Error('Cycle');
    error.cause = error;
    expect(JSON.parse(serializeErrorChain(error))).toEqual([
      { name: 'Error', message: 'Cycle' }, { message: 'Circular error cause' },
    ]);
    expect(serializeErrorChain('private-value')).toBe('[{"message":"Unknown error"}]');
  });
});

describe('safeProviderLogMessage', () => {
  it('hides payment provider object ids and keys and keeps snake_case words and the platform ids', () => {
    expect(safeProviderLogMessage(
      "[order-refund] job=refund-1 status=blocked_permission error=No such payment_intent: 'pi_3PqRsTuVwXyZ1234'; charge ch_3PqRsTuVwXyZ1234, refund re_1PqRsTuVwXyZ, payout pyr_1AbCdEfGh, invoice in_1AbCdEfGhIj, customer cus_Q1w2e3r4t5, account acct_1AbCdEfGhIj, setup seti_1AbCdEfGh, source src_1AbCdEfGh, key rk_live_51AbCdEfGh in_transit\nparams: secret",
    )).toBe("[order-refund] job=refund-1 status=blocked_permission error=No such payment_intent: '[provider id]'; charge [provider id], refund [provider id], payout [provider id], invoice [provider id], customer [provider id], account [provider id], setup [provider id], source [provider id], key [provider id] in_transit");
  });
});
