import { describe, expect, it } from 'vitest';

import {
  configuredPasswordsRequiredOn,
  parseDeploymentExposure,
  publicDemoFixtureRefusal,
} from './deployment-exposure.js';
import { isSeededAccountEmail, resolveSmokeTenantPasswords, SMOKE_TENANT_CREATOR_EMAIL } from './smoke-tenant.js';

describe('parseDeploymentExposure', () => {
  it.each([undefined, '', '  ', 'private'])('reads %j as private', (raw) => {
    expect(parseDeploymentExposure(raw)).toBe('private');
  });

  it.each(['public', 'Public', 'publik', 'internet'])('treats %j as public so a typo never relaxes the rules', (raw) => {
    expect(parseDeploymentExposure(raw)).toBe('public');
  });
});

describe('configuredPasswordsRequiredOn', () => {
  it('keeps the production requirement whatever the exposure', () => {
    expect(configuredPasswordsRequiredOn({ production: true, exposure: 'private' })).toBe('production');
    expect(configuredPasswordsRequiredOn({ production: true, exposure: 'public' })).toBe('production');
  });

  it('requires configured passwords on a public non-production deployment', () => {
    expect(configuredPasswordsRequiredOn({ production: false, exposure: 'public' })).toBe('a publicly reachable deployment');
  });

  it('leaves a private non-production deployment on the demo password', () => {
    expect(configuredPasswordsRequiredOn({ production: false, exposure: 'private' })).toBeNull();
  });

  it('refuses the demo password and a missing password on a public deployment', () => {
    const requiredOn = configuredPasswordsRequiredOn({ production: false, exposure: 'public' });
    expect(resolveSmokeTenantPasswords({
      requiredOn,
      demoPassword: 'demo-password-15',
      configured: { member: undefined, creator: 'creator-secret' },
    })).toEqual({
      ok: false,
      reason: 'SMOKE_MEMBER_PASSWORD is required to seed the smoke tenant on a publicly reachable deployment',
    });
    expect(resolveSmokeTenantPasswords({
      requiredOn,
      demoPassword: 'demo-password-15',
      configured: { member: 'member-secret', creator: 'demo-password-15' },
    })).toEqual({ ok: false, reason: 'SMOKE_CREATOR_PASSWORD must not be the shared demo password' });
  });
});

describe('publicDemoFixtureRefusal', () => {
  it('refuses the shared-password demo fixtures only on a public deployment', () => {
    expect(publicDemoFixtureRefusal('public')).toContain('shared demo password');
    expect(publicDemoFixtureRefusal('private')).toBeNull();
  });
});

describe('isSeededAccountEmail', () => {
  it('covers every demo account and the smoke accounts', () => {
    expect(isSeededAccountEmail('creator@together.dev')).toBe(true);
    expect(isSeededAccountEmail(` ${SMOKE_TENANT_CREATOR_EMAIL.toUpperCase()} `)).toBe(true);
  });

  it('leaves other addresses alone', () => {
    expect(isSeededAccountEmail('kontakt@togethercommunity.app')).toBe(false);
    expect(isSeededAccountEmail('someone@together.dev.example')).toBe(false);
  });
});
