import type { Result } from '#core/domain/index.js';
import type { OAuth2Prompt, OAuth2Scope } from '#core/domain/oauth2.js';

export interface OAuth2Client {
  id: string;
  tenantId: string;
  workspaceSlug: string;
  workspaceName: string;
  name: string;
  redirectHost: string;
  redirectUris: string[];
  secretHash: string;
  secretExpiresAt: string;
  credentialVersion: number;
}

export interface OAuth2SessionBinding {
  sessionId: string;
  userId: string;
}

interface OAuth2Authorization {
  redirectUri: string;
  scopes: OAuth2Scope[];
  nonce: string;
  codeChallenge: string;
}

interface OAuth2RequestFields extends OAuth2Authorization {
  id: string;
  clientId: string;
  state: string;
  prompt: OAuth2Prompt[];
  maxAge: number | null;
}

export interface OAuth2Request extends OAuth2RequestFields {
  tenantId: string;
  binding: OAuth2SessionBinding | null;
  createdAt: string;
  expiresAt: string;
}

interface OAuth2CodeDraft {
  codeHash: string;
  authTime: string;
}

interface OAuth2Code extends OAuth2Authorization {
  tenantId: string;
  clientId: string;
  userId: string;
  sessionId: string | null;
  authTime: string;
}

interface OAuth2Access {
  workspaceSlug: string;
  redirectHost: string;
  tenantId: string;
  clientId: string;
  userId: string;
  scopes: OAuth2Scope[];
  subject: string;
}

export interface OAuth2Repository {
  findActiveClient(id: string): Promise<OAuth2Client | null>;
  createRequest(tenantId: string, input: OAuth2RequestFields & {
    binding: OAuth2SessionBinding | null;
  }): Promise<OAuth2Request | null>;
  findRequestTenant(id: string): Promise<string | null>;
  bindRequest(tenantId: string, id: string, binding: OAuth2SessionBinding): Promise<OAuth2Request | null>;
  decideRequest(tenantId: string, id: string, binding: OAuth2SessionBinding, decision:
    | { kind: 'deny' }
    | { kind: 'allow'; code: OAuth2CodeDraft; newSubject: string },
  ): Promise<OAuth2Request | null>;
  issueCodeForGrant(tenantId: string, clientId: string,
    code: OAuth2Authorization & OAuth2SessionBinding & OAuth2CodeDraft,
  ): Promise<boolean>;
  exchangeCode<T>(tenantId: string, clientId: string, input: {
    credentialVersion: number;
    codeHash: string;
    redirectUri: string;
    verifyPkce: (challenge: string) => boolean;
    tokenHash: string;
    issue: (code: OAuth2Code, subject: string) => Promise<T | null>;
  }): Promise<Result<T, 'invalid_client' | 'invalid_grant'>>;
  findAccessToken(tokenHash: string): Promise<OAuth2Access | null>;
}
