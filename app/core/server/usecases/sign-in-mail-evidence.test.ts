import { describe, expect, it, vi } from 'vitest';

import type { EmailSendProjection, Identity } from '#core/domain/index.js';

import { readMyLatestSignInMail } from './sign-in-mail-evidence.js';

const SINCE = '2026-09-13T10:00:00.000Z';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: 'user-1',
  email: 'member@acme.test',
  name: 'Member',
  emailVerified: true,
  image: null,
  tenantAccess: 'member',
  tenantId: 'tenant-1',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: null,
  memberId: 'member-1',
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
  ...overrides,
});

const sent: EmailSendProjection = {
  id: 'auth-send-1',
  tenantId: 'tenant-1',
  kind: 'transactional',
  recipient: 'member@acme.test',
  subject: 'auth-magic-link',
  sourceKind: 'auth-magic-link',
  source: 'auth-magic-link',
  sourceApp: null,
  status: 'sent',
  skipReason: null,
  failureCode: null,
  failureMessage: null,
  deliveryStatus: null,
  deliveryOccurredAt: null,
  campaignId: null,
  campaignName: null,
  sesMessageId: 'provider-message-1',
  transport: 'platform',
  createdAt: '2026-09-13T10:00:01.000Z',
  sentAt: '2026-09-13T10:00:02.000Z',
};

const setup = (rows: EmailSendProjection[] = [sent], deploymentEnvironment = 'staging') => {
  const listByEmailAcrossKinds = vi.fn(async () => rows);
  return { listByEmailAcrossKinds, deps: { deploymentEnvironment, emailSends: { listByEmailAcrossKinds } } };
};

const read = (rows: EmailSendProjection[]) =>
  readMyLatestSignInMail({ identity: identity() }, { since: SINCE }, setup(rows).deps);

describe('own sign-in mail evidence', () => {
  it('reads only the workspace and address of the signed-in person', async () => {
    const { deps, listByEmailAcrossKinds } = setup();

    expect(await readMyLatestSignInMail({ identity: identity() }, { since: SINCE }, deps)).toEqual({
      ok: true,
      value: { status: 'sent', queuedAt: sent.createdAt, settledAt: sent.sentAt },
    });
    expect(listByEmailAcrossKinds).toHaveBeenCalledExactlyOnceWith('tenant-1', 'member@acme.test');
  });

  it.each(['production', 'preview', 'development', 'unset', ''])(
    'does not exist when the deployment environment is "%s"',
    async (environment) => {
      const { deps, listByEmailAcrossKinds } = setup([sent], environment);

      expect(await readMyLatestSignInMail({ identity: identity() }, { since: SINCE }, deps))
        .toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(listByEmailAcrossKinds).not.toHaveBeenCalled();
    },
  );

  it('refuses a person without access to the workspace', async () => {
    const { deps, listByEmailAcrossKinds } = setup();

    expect(await readMyLatestSignInMail(
      { identity: identity({ tenantAccess: 'none', memberId: null }) },
      { since: SINCE },
      deps,
    )).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(listByEmailAcrossKinds).not.toHaveBeenCalled();
  });

  it('reports queued and failed mail without a settlement time', async () => {
    for (const status of ['queued', 'failed'] as const) {
      expect(await read([{ ...sent, status, sentAt: null }])).toEqual({
        ok: true,
        value: { status, queuedAt: sent.createdAt, settledAt: null },
      });
    }
  });

  it('ignores older mail, other kinds and other transports', async () => {
    expect(await read([
      { ...sent, createdAt: '2026-09-13T09:59:59.999Z' },
      { ...sent, sourceKind: 'auth-password-reset' },
      { ...sent, transport: 'tenant-ses' },
      { ...sent, kind: 'marketing' },
    ])).toEqual({ ok: true, value: null });
  });
});
