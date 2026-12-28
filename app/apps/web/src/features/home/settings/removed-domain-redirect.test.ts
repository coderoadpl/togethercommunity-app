import { describe, expect, it } from 'vitest';

import { isOnDomain, resolveRemovedDomainRedirect } from './removed-domain-redirect.js';

const removedDomain = 'courses.acme.example';
const current = new URL(`https://${removedDomain}/panel/settings?source=studio#domains`);

describe('isOnDomain', () => {
  it.each([
    ['https://courses.acme.example/panel', true],
    ['https://COURSES.Acme.Example.:9443/panel', true],
    ['https://acme.example/panel', false],
    ['https://courses.acme.example.other.example/panel', false],
    ['https://other.example/courses.acme.example', false],
  ])('reads %s as on the domain: %s', (url, expected) => {
    expect(isOnDomain(new URL(url), 'Courses.Acme.Example.')).toBe(expected);
  });
});

describe('resolveRemovedDomainRedirect', () => {
  it('accepts and refuses destinations without newer URL APIs', () => {
    const descriptors = ['canParse', 'parse'].map((name) => [name, Object.getOwnPropertyDescriptor(URL, name)] as const);
    try {
      for (const [name] of descriptors) Object.defineProperty(URL, name, { configurable: true, value: undefined });
      expect(URL.canParse).toBeUndefined();
      expect(URL.parse).toBeUndefined();
      expect(resolveRemovedDomainRedirect(current, removedDomain, 'https://academy.example'))
        .toBe('https://academy.example/panel/settings?source=studio#domains');
      expect(resolveRemovedDomainRedirect(current, removedDomain, 'http://acme.localhost:48900'))
        .toBe('http://acme.localhost:48900/panel/settings?source=studio#domains');
      for (const origin of ['invalid', 'http://academy.example', 'https://name:password@academy.example', 'https://academy.example/path']) {
        expect(resolveRemovedDomainRedirect(current, removedDomain, origin)).toBeNull();
      }
    } finally {
      for (const [name, descriptor] of descriptors) {
        if (descriptor !== undefined) Object.defineProperty(URL, name, descriptor);
        else Reflect.deleteProperty(URL, name);
      }
    }
  });
  it.each([
    'https://academy.example',
    'https://acme.together.example',
    'http://acme.localhost:48900',
    'http://[::1]:48900',
  ])('moves the current page to %s', (origin) => {
    expect(resolveRemovedDomainRedirect(current, removedDomain, origin))
      .toBe(`${origin}/panel/settings?source=studio#domains`);
  });

  it('matches hostnames regardless of case, trailing dot or source port', () => {
    const source = new URL('https://COURSES.Acme.Example.:9443/panel/settings');
    expect(resolveRemovedDomainRedirect(source, 'Courses.Acme.Example', 'https://acme.together.example/'))
      .toBe('https://acme.together.example/panel/settings');
    expect(resolveRemovedDomainRedirect(current, 'Courses.Acme.Example.', 'https://acme.together.example'))
      .toBe('https://acme.together.example/panel/settings?source=studio#domains');
  });

  it('does not navigate if the removed domain is not the current hostname', () => {
    expect(resolveRemovedDomainRedirect(current, 'acme.example', 'https://acme.together.example')).toBeNull();
  });

  it('keeps URL-like page fields on the canonical origin', () => {
    const source = new URL(`https://${removedDomain}//other.example/panel?returnTo=https://other.example/#//other.example`);
    expect(resolveRemovedDomainRedirect(source, removedDomain, 'https://acme.together.example'))
      .toBe('https://acme.together.example//other.example/panel?returnTo=https://other.example/#//other.example');
  });

  it.each([
    'not a URL',
    'https:acme.together.example',
    '//acme.together.example',
    'mailto:team@acme.example',
    'http://acme.together.example',
    'http://acme.localhost.example',
    'https://name:password@acme.together.example',
    'https://@acme.together.example',
    'https://acme.together.example/panel',
    'https://acme.together.example/panel/..',
    'https://acme.together.example/?',
    'https://acme.together.example/#domains',
    'https://COURSES.ACME.EXAMPLE.:9443',
  ])('refuses %s as the destination', (origin) => {
    expect(resolveRemovedDomainRedirect(current, removedDomain, origin)).toBeNull();
  });
});
