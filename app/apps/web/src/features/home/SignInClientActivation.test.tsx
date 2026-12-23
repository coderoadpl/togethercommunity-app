import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, it } from 'vitest';

import { en } from '../../i18n/en.js';
import { oauthEn } from '../../i18n/oauth.en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { SignInClientsPanel } from './settings/SignInClientsPanel.js';

const id = 'sc_aaaaaaaaaaaaaaaaaaaaaa';
const host = 'return.example.com';
const date = '2026-03-01T10:00:00.000Z';
const client = {
  id, name: 'External app', redirectHost: host, redirectUris: [`https://${host}/callback`],
  state: 'pending_activation', credentialVersion: 1, createdAt: date, updatedAt: date,
  hostVerifiedAt: null, secretRotatedAt: null, secretExpiresAt: date, retiredAt: null, activatedAt: null,
};
const endpoint = `/api/sign-in-clients/${id}`;
const success = <T,>(data: T) => HttpResponse.json({ ok: true, data });

it('shows the one-time TXT proof and refreshes the status when DNS is verified', async () => {
  let verified = false;
  const current = () => verified ? { ...client, hostVerifiedAt: date, hostProofMethod: 'dns_txt' } : client;
  const txtName = `_together-sign-in.${host}`;
  const txtValue = `tc-host-proof=${'b'.repeat(43)}`;
  server.use(
    http.get('/api/sign-in-clients', () => success({ clients: [current()], nextCursor: null })),
    http.post(`${endpoint}/activation-request`, () => success({ txtName, txtValue, expiresAt: date })),
    http.post(`${endpoint}/activation-check`, () => { verified = true; return success({ client: current() }); }),
  );
  renderWithProviders(<SignInClientsPanel tenantId="workspace" />);
  await userEvent.click(screen.getByRole('button', { name: oauthEn.manageClients }));
  expect(await screen.findByText(oauthEn.activationStatus.pending_activation)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: oauthEn.requestActivation }));
  expect(await screen.findByText(txtName)).toBeVisible();
  expect(screen.getByText(txtValue)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: oauthEn.checkDns }));
  expect(await screen.findByText(oauthEn.activationStatus.awaitingApproval)).toBeVisible();
  expect(screen.queryByText(txtValue)).toBeNull();
});

it('replaces an expired DNS proof and reloads the pending status', async () => {
  let replaced = false;
  const txtValue = `tc-host-proof=${'c'.repeat(43)}`;
  server.use(
    http.get('/api/sign-in-clients', () => success({
      clients: [replaced ? client : { ...client, hostVerifiedAt: date, hostProofMethod: 'dns_txt' }], nextCursor: null,
    })),
    http.post(`${endpoint}/activation-request`, () => {
      replaced = true;
      return success({ txtName: `_together-sign-in.${host}`, txtValue, expiresAt: '2026-12-15T10:00:00.000Z' });
    }),
  );
  renderWithProviders(<SignInClientsPanel tenantId="workspace" />);
  await userEvent.click(screen.getByRole('button', { name: oauthEn.manageClients }));
  expect(await screen.findByText(oauthEn.activationStatus.awaitingApproval)).toBeVisible();
  expect(screen.queryByRole('button', { name: oauthEn.checkDns })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: oauthEn.replaceChallenge }));
  expect(await screen.findByText(oauthEn.activationStatus.pending_activation)).toBeVisible();
  expect(screen.getByText(txtValue)).toBeVisible();
  expect(screen.getByRole('button', { name: oauthEn.checkDns })).toBeVisible();
});

it.each([
  [{ ...client, hostVerifiedAt: date, hostProofMethod: 'operator_attested' }, 'awaitingApproval'],
  [{ ...client, state: 'active', hostVerifiedAt: date, hostProofMethod: 'dns_txt', activatedAt: date }, 'active'],
] as const)('does not replace proof for a client with status %j', async (current, status) => {
  server.use(http.get('/api/sign-in-clients', () => success({ clients: [current], nextCursor: null })));
  renderWithProviders(<SignInClientsPanel tenantId="workspace" />);
  await userEvent.click(screen.getByRole('button', { name: oauthEn.manageClients }));
  expect(await screen.findByText(oauthEn.activationStatus[status])).toBeVisible();
  expect(screen.queryByRole('button', { name: oauthEn.replaceChallenge })).toBeNull();
  expect(screen.queryByRole('button', { name: oauthEn.requestActivation })).toBeNull();
});
