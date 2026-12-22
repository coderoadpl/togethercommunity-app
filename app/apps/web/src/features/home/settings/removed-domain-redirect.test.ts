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
