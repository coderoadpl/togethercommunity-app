import { Box, Paper } from '@mui/material';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { SignInClientPublic } from '#core/domain/index.js';

import { OAuthConsentView, OAuthErrorView } from '../features/auth/OAuthConsentView.js';
import { PendingSignInClientsList } from '../features/auth/PlatformSignInClients.js';
import { SignInClientActivationView } from '../features/home/settings/SignInClientsPanel.js';

const meta = { title: 'Sign-in/OAuth provider' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const client = {
  id: 'sc_aaaaaaaaaaaaaaaaaaaaaa', name: 'Field Notes', redirectHost: 'signin.field-notes.example',
  redirectUris: ['https://signin.field-notes.example/auth/callback'],
  credentialVersion: 1, createdAt: '2026-02-14T09:00:00.000Z', updatedAt: '2026-02-14T09:00:00.000Z',
  secretRotatedAt: null, secretExpiresAt: '2026-05-14T09:00:00.000Z', retiredAt: null, activatedAt: null,
  hostVerifiedAt: null, state: 'pending_activation',
} satisfies SignInClientPublic;

export const Consent: Story = {
  render: () => <OAuthConsentView request={{ clientName: client.name, redirectHost: client.redirectHost,
    workspaceName: 'Maple Studio', email: 'alex@example.com', scopes: ['openid', 'profile', 'email'] }}
    onDecision={() => undefined} onSwitch={() => undefined} />,
};

export const AuthorizationError: Story = { render: () => <OAuthErrorView code="invalid_client" /> };

export const ConsentDenied: Story = {
  render: () => <OAuthErrorView code="access_denied" returnAction={{ onClick: () => undefined }} />,
};

export const Activation: Story = {
  render: () => <Box sx={{ maxWidth: '46rem', mx: 'auto', p: 2 }}><Paper variant="outlined" sx={{ p: 3 }}>
    <SignInClientActivationView client={client} challenge={{
      txtName: `_together-sign-in.${client.redirectHost}`, txtValue: 'tc-host-proof=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      expiresAt: '2026-02-17T09:00:00.000Z',
    }} onCheck={() => undefined} onRequest={() => undefined} />
  </Paper></Box>,
};

export const ReplaceDnsChallenge: Story = {
  render: () => <Box sx={{ maxWidth: '46rem', mx: 'auto', p: 2 }}><Paper variant="outlined" sx={{ p: 3 }}>
    <SignInClientActivationView client={{ ...client, hostVerifiedAt: '2026-02-14T10:00:00.000Z', hostProofMethod: 'dns_txt' }}
      challenge={null} onCheck={() => undefined} onRequest={() => undefined} />
  </Paper></Box>,
};

export const ApprovalQueue: Story = {
  render: () => <Box sx={{ maxWidth: '46rem', mx: 'auto', p: 2 }}><Paper variant="outlined" sx={{ p: 3 }}>
    <PendingSignInClientsList clients={[{ id: client.id, name: client.name, redirectHost: client.redirectHost,
      redirectUris: client.redirectUris, workspaceSlug: 'maple-studio', hostProofMethod: 'dns_txt' }]} onDecision={() => undefined} />
  </Paper></Box>,
};
