import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface TenantRepositoryMethod {
  file: string;
  line: number;
  method: string;
  repository: string;
  subject: string;
}

export interface TenantScopeAudit {
  excludedPorts: string[];
  exceptions: TenantRepositoryMethod[];
  ignoredTenantParameters: TenantRepositoryMethod[];
  methods: TenantRepositoryMethod[];
  scoped: TenantRepositoryMethod[];
  staleExcludedPorts: string[];
  staleExceptions: string[];
  violations: TenantRepositoryMethod[];
}

export interface TenantScopeSource {
  file: string;
  source: string;
}

export const TENANT_SCOPE_EXCEPTIONS: Readonly<Record<string, string>> = {
  'AccountEmailChangeAuthPort.verifyPassword': 'A password belongs to the platform account, not to a tenant membership; the caller is the signed-in account itself.',
  'AccountEmailChangeRepository.discardPending': 'Pending address changes belong to the platform account; the caller is the signed-in account itself, so every pending change of that account is discarded.',
  'AccountEmailChangeRepository.purgeExpiredBefore': 'A platform worker removes address change requests that expired a day earlier across all tenants.',
  'AccountEmailChangeRepository.findPending': 'Looked up by the SHA-256 digest of a 256-bit link token; the confirm use case then rejects a row whose tenant differs from the workspace resolved from the request host.',
  'CheckoutTestTokenRepository.purgeExpiredBefore': 'A platform worker removes test purchase tokens that expired a day earlier across all tenants.',
  'MemberEmailReassignmentStore.lockAccountEmail': 'Share-locks and returns only the address of the platform account that the staff action just resolved by the requested address, so the action can refuse when the holder moved that address away; the account belongs to no single workspace and only member rows of the authorized workspace are written.',
  'AccountSecurityReader.read': 'Authentication security state belongs to the platform user identity, not to a tenant membership.',
  'EntitlementSubjectReader.readInSnapshot': 'Opens one read-only database snapshot without selecting data; membership, evidence, grant and subscription reads remain explicitly tenant-scoped inside the snapshot.',
  'EntitlementSubjectReads.findAccountByEmail': 'An e-mail address names one platform account; the entitlement check then reads only that account\'s member row in the workspace resolved for the application key (findMemberByUser takes tenantId), and the account itself is never returned.',
  'EntitlementSubjectReads.findAccountById': 'Reads only the verified flag of the account that a member row of the workspace resolved for the application key names (findMemberById takes tenantId), or reads the placeholder id of a lookup that matches nobody and discards the result, so a member id lookup follows the same verified-account rule as an e-mail lookup; the account itself is never returned.',
  'AccountIdentityReader.findById': 'Called only by shop management key and application key authentication with the issuer user id stored on the key row the presented secret matched in the resolved workspace; the identity is then used only with an owner grant in that workspace (a direct owner grant for an application key).',
  'PushDeviceRepository.removeForUser': 'A user removes their own device token; the delete matches the token and the signed-in user id, so it can only remove rows that user owns, in any workspace.',
  'TelemetryTenantDirectory.listTenantIds': 'The platform telemetry worker discovers connected tenants before tenant-scoped outbox delivery.',
  'MarketingOutboxRepository.listTenantIds': 'The platform delivery worker discovers tenant queues before tenant-scoped dispatch.',
  'MarketingSnsInboxRepository.listTenantIds': 'The platform inbox worker discovers tenant queues before tenant-scoped application.',
  'ErasedAddressBackfillRepository.listTenantIds': 'The platform backfill discovers workspaces before verifying keys and scrubbing inside each tenant boundary.',
  'MetaCapiRepository.listDueTenantIds': 'The platform Meta conversions worker discovers tenants with due outbox rows before tenant-scoped dispatch.',
  'AccountAvatarTenantReader.listTenantIdsForUser': "Google sign-in discovers every member tenant before copying the provider avatar into each tenant boundary, and GET /api/tenants via tenants.ts lists the caller's member communities.",
  'AutoInvoiceJobRepository.claimDue': 'A platform worker leases the next due job across all tenants.',
  'AutomationIdempotencyRepository.sweepExpired': 'A platform worker removes expired keys across all tenants.',
  'ConsentEvidenceRetentionRepository.listExpiredTenantIds': 'A platform retention worker discovers tenants with expired consent evidence.',
  'EmailOutboxRepository.claimBatch': 'A platform dispatcher leases deliverable messages across all tenants.',
  'EmailOutboxRepository.enqueue': 'The atomic input carries a nullable tenantId because platform email has no tenant.',
  'EmailOutboxRepository.markFailed': 'The dispatcher updates only the message held by its run lease.',
  'EmailOutboxRepository.markSent': 'The dispatcher updates only the message held by its run lease.',
  'ChangeProposalTransactionScope.savepoint': 'A savepoint nests inside a change proposal transaction that is already bound to one tenant.',
  'EnrollmentTransactionPort.run': 'The transaction wrapper supplies atomic database execution without reading tenant data itself.',
  'PaymentTransactionPort.run': 'The transaction wrapper supplies atomic database execution without reading tenant data itself.',
  'DevEmailReader.findByRecipient': 'The development email sink is platform scratch data without tenant ownership.',
  'DevMagicLinkReader.findByEmail': 'The development magic-link sink is platform scratch data without tenant ownership.',
  'DevSinkPurge.purge': 'Development startup clears all platform scratch sinks.',
  'HealthPort.pingDatabase': 'The platform health probe checks connectivity without reading tenant data.',
  'HealthPort.migrationCounts': 'The platform readiness probe counts applied migrations without touching tenant data.',
  'HealthPort.schemaStatus': 'The platform health probe reads migration bookkeeping without touching tenant data.',
  'ImpersonationSessionRepository.listLapsedTenantIds': 'A platform worker discovers tenants holding views that lapsed without an exit.',
  'KsefSubmissionJobRepository.claimDue': 'A platform worker leases the next due job across all tenants.',
  'FreeCheckoutFulfilmentRepository.claimDue': 'A platform worker leases the next due free checkout fulfilment across all tenants.',
  'FreeCheckoutFulfilmentRepository.countDue': 'A platform worker counts the due free checkout fulfilments of all tenants it left for the next run.',
  'NotificationFanoutJobRepository.claimDue': 'A platform worker leases due fan-out jobs across all tenants.',
  'OrderRefundJobRepository.claimDue': 'A platform worker leases the next due refund job across all tenants.',
  'OrderRefundJobRepository.countDue': 'A platform worker counts the due refund jobs of all tenants it left for the next run.',
  'RefundJobQueue.claimDue': 'A platform worker leases the next due sold-out or staff refund across all tenants.',
  'RefundJobQueue.countDue': 'A platform worker counts the due sold-out and staff refunds of all tenants it left for the next run.',
  'PlatformAuditRepository.record': 'Platform audit entries record operator actions taken outside any tenant boundary.',
  'PlatformDataResetPort.run': 'The disposable-environment reset rebuilds every demo tenant, so it spans all of them by definition.',
  'SmokeTenantReseedPort.run': 'The smoke-tenant reseed owns its tenant ID; the caller cannot choose which tenant is rebuilt.',
  'MarketingDirectoryJobs.tenantIds': 'A platform worker discovers tenants with import or member synchronization work.',
  'MarketingJobRepository.listRetentionTenantIds': 'A platform worker discovers tenants due for retention work.',
  'MarketingJobRepository.listRunnableCampaigns': 'A platform worker discovers runnable campaigns with their tenant IDs.',
  'MarketingJobRepository.listSesIdentityRefreshTenantIds': 'A platform worker discovers tenants due for identity refresh.',
  'MarketingJobRepository.listSesTenantIds': 'A platform worker discovers tenants due for SES polling.',
  'CertificateAdmissionDirectory.readSnapshot': 'The private certificate admission service reads only workspace slugs and verified domain names in one platform-wide statement before a tenant is known; it exposes no workspace records.',
  'PublicRateLimitReader.hasCapacity': 'Public rate-limit checks use the same bucket keys as claims.',
  'PublicRateLimitRepository.claim': 'Public routes are throttled before a tenant is known; the bucket key carries the tenant when one is resolved.',
  'PublicRateLimitRepository.purgeExpired': 'A platform worker removes expired rate-limit windows across all tenants.',
  'SchedulerRunRepository.failStale': 'A platform worker closes stale runs across all tenants.',
  'QuarantinedImageRepository.listTenantIdsToSweep': 'The scheduled sweep discovers workspaces holding images to remove before releasing them in tenant-scoped transactions.',
  'QuarantinedImageRepository.listTenantIdsWithUploadsBefore': 'The scheduled sweep discovers workspaces holding expired image upload records before removing them with tenant-scoped calls.',
  'QuarantinedImageRepository.listTenantIdsWithPublicationsBefore': 'The scheduled sweep discovers workspaces holding unfinished image publication records before removing them in tenant-scoped transactions.',
  'KeyDownloadFileRepository.listTenantIdsToSweep': 'The scheduled sweep discovers workspaces holding staged download rows to remove before removing them with tenant-scoped calls.',
  'StockRepository.releaseExpired': 'The minute tick releases expired checkout reservations across all tenants; each release runs in its own tenant-scoped transaction.',
  'SchedulerRunRepository.finalize': 'A scheduler run is a platform aggregate containing per-tenant results.',
  'SchedulerRunRepository.getWithTenants': 'Operator diagnostics read a platform run and all of its tenant results.',
  'SchedulerRunRepository.listPage': 'Operator diagnostics list platform scheduler runs.',
  'SchedulerRunRepository.purge': 'A platform worker applies retention to scheduler aggregates across all tenants.',
  'SchedulerRunRepository.start': 'A scheduler run is a platform aggregate spanning tenants.',
  'TenantDomainRepository.findByDomain': 'Tenant resolution must look up a tenant before a tenant ID exists.',
  'TenantDomainRepository.findAnyByDomain': 'Domain uniqueness spans the platform, so the check runs before the owning tenant is known.',
  'TenantDomainRepository.listVerifiedDomains': 'Domain routing builds a platform-wide verified-domain index.',
  'TenantDomainRepository.listOldestPendingPerTenant': 'A platform worker leases pending domains across all tenants.',
  'StudioReachabilityRepository.listLeastRecentlyChecked': 'A platform worker checks the hosts that hold a Studio override across all tenants; each result is then stored by tenant.',
  'TenantDirectory.listAll': 'The platform deep-health probe (checkDeepHealth in deep-health.ts) enumerates every tenant before any tenant ID exists, and the platform Meta conversions worker (dispatchMetaCapi in meta-capi.ts) reads it only for a stable rotation order: it visits only tenants returned by MetaCapiRepository.listDueTenantIds and passes each tenant ID to tenant-scoped repository calls.',
  'TenantRepository.createTenantWithOwnerGrant': 'Tenant provisioning creates the tenant boundary and its first grant atomically.',
  'TenantRepository.findBySlug': 'Tenant resolution must look up a tenant before a tenant ID exists.',
  'TenantRepository.findSole': 'Single-tenant resolution must identify the sole tenant before a tenant ID exists.',
  'TenantRepository.hasAny': 'Bootstrap admission checks whether any tenant exists before creating the tenant boundary.',
  'FurgonetkaTrackingRepository.findWebhook': 'A hashed provider capability resolves either the owning non-inheriting workspace or the owning active organization and linked company before scoped enqueue.',
  'FurgonetkaTrackingRepository.enqueue': 'Called only by receiveFurgonetkaWebhook after findWebhook validates a hashed capability token; workspace targets scope writes to that tenant and non-inheriting status, while organization targets scope writes via tenants joined to active organizations and tenant_config_sources for shipping_furgonetka.',
  'FurgonetkaTrackingRepository.readOrganizationWebhook': 'Called only by readOrganizationFurgonetkaWebhook after verifyOrganizationFurgonetkaOwner (authorizeOrganization with organization:secret:write and verified-email canonical-origin cookie session) for that organization.',
  'FurgonetkaTrackingRepository.rotateOrganizationWebhook': 'Called only by rotateOrganizationFurgonetkaWebhook after verifyOrganizationFurgonetkaOwner (authorizeOrganization with organization:secret:write and verified-email canonical-origin cookie session) for that organization.',
  'OrganizationFurgonetkaSettingsStore.read': 'Called only by organization Furgonetka use-cases after authorizeOrganization (organization:secret:read or organization:secret:write) or by the inheriting workspace effective reader scoped to the workspace\'s linked organization.',
  'OrganizationFurgonetkaSettingsStore.findStateSlot': 'Called only by finishOrganizationFurgonetkaOAuth after verifyOrganizationFurgonetkaOwner (authorizeOrganization with organization:secret:write and verified-email canonical-origin cookie session) for that organization.',
  'OrganizationFurgonetkaSettingsStore.change': 'Called only by organization Furgonetka mutations after authorizeOrganization (organization:secret:write) or by single-flight token refresh for an active inheriting organization; locks the organization row first and writes only that organization\'s slot and secrets.',
  'OrganizationStorageRepository.read': 'Called only by organization storage use-cases after authorizeOrganization (organization:secret:read or organization:secret:write) for that organization; an inheriting workspace reads the connection through EffectiveTenantConfigReader.findInheritedStorage, which takes its tenant ID.',
  'OrganizationStorageRepository.configure': 'Called only by configureOrganizationStorage after authorizeOrganization (organization:secret:write); locks the organization row first and writes only that organization\'s storage secret and audit row.',
  'FurgonetkaTrackingRepository.listDue': 'A platform cron discovers due shipments before taking a tenant-scoped shipment lease.',
  'ShipmentTrackingRepository.listDueShipx': 'A platform cron discovers due ShipX shipments before each refresh rechecks the tenant-scoped order and shipment.',
  'ShipmentTrackingRepository.findShipxWebhook': 'A hashed ShipX capability resolves the owning tenant before the receiver performs any tenant-scoped lookup or scheduling.',
  'FurgonetkaSettingsDeps.randomState': 'Generates random OAuth state; does not access tenant data.',
  'ShipxWebhookSettingsDeps.randomState': 'Generates a capability nonce locally; it does not access tenant data.',
  'ShipxWebhookSettingsDeps.hashCapability': 'Hashes a capability locally; the resulting lookup is tenant-resolved by the repository.',
  'ShipxWebhookDeps.verifySignature': 'Verifies supplied webhook bytes with an already resolved secret and does not access tenant data.',
  'FurgonetkaSettingsDeps.hashState': 'Hashes the OAuth state locally; lookups are independently tenant-scoped.',
  'FurgonetkaSettingsDeps.wait': 'Sleeps during refresh contention; does not access tenant data.',
  'SanitizeStagingSecretsDeps.sanitizeFurgonetka': 'The existing disposable-environment secret sanitation job discovers copied slots and sanitizes each in its own tenant boundary.',
  'SanitizeStagingSecretsDeps.removeCopiedSignInState': 'The explicitly requested staging operation removes copied OAuth credentials, requests and host challenges across the disposable database.',
  'SignInClientActivationRepository.findActivationTenant': 'Platform owners resolve the workspace from a globally unique client ID before a scoped lifecycle mutation.',
  'SignInClientActivationRepository.listPendingActivation': 'The platform-owner review queue covers all workspaces.',
  'OAuth2Repository.findActiveClient': 'OAuth client authentication resolves the workspace from a globally unique client ID before any scoped operation.',
  'OAuth2Repository.findRequestTenant': 'The opaque consent request ID resolves a workspace before the scoped, session-bound read.',
  'OAuth2Repository.findAccessToken': 'The unique access-token digest resolves the workspace and account before an eligibility check.',
  'OAuthMessages.requestTitle': 'Formats a localized consent heading from the client display name; it reads no stored data.',
  'UnenvelopedJson.decode': 'Decodes an HTTP response body already received by the web client; it reads no stored data.',
  'TenantSecretScanPort.listAll': 'The disposable-environment secret sanitizer inspects every stored secret before any tenant ID exists.',
  'TenantSecretScanPort.deleteById': 'The sanitizer removes the exact rows its own scan already identified.',
  'TenantSesSettingsRepository.findByWebhookToken': 'The signed provider webhook token resolves the owning tenant.',
  'TenantAccessReader.findStaffGrant': 'Tenant resolution may start from a slug before a tenant ID exists.',
  'TenantAccessReader.listTenantsForStaff': 'Sign-in discovers the tenants available to a platform user.',
  'OrganizationRepository.createWithOwner': 'Called only by createOrganization behind the operator-secret route with the operator context (tenant:provision); it creates the organisation, so no organisation or tenant ID exists before it.',
  'OrganizationRepository.findById': 'Called by organizationContext next to the membership lookup keyed by the caller\'s own server-resolved session user id (the status only completes that membership), by getOrganization after authorizeOrganization, and by listOrganizations only with organisation ids taken from the caller\'s own memberships (listForUser keyed by the session user id).',
  'OrganizationRepository.setMaxWorkspaces': 'Called only by setOrganizationLimits behind the operator-secret route with the operator context (tenant:provision); no tenant is involved.',
  'OrganizationRepository.findSettings': 'Called only by getOrganization after authorizeOrganization (organization:read) for that organisation.',
  'OrganizationRepository.updateSettings': 'Called only by updateOrganization after authorizeOrganization (organization:settings:write) for that organisation.',
  'OrganizationStripeRepository.readMode': 'Organization-scoped payment configuration read for authorized configuration and status; inherited workspace existence is restricted to this organization and mode.',
  'OrganizationStripeRepository.loadSlot': 'Organization webhook signature verification reads only this organization and mode\'s slot; inherited workspace existence is restricted to this organization and mode.',
  'OrganizationStripeWebhookReader.findOwners': 'A signed organization webhook reads owner candidates linked to the route organization and selected mode, accepts at most two ids and selects exactly one tenant; the current source or valid organization-route grace is then checked for that tenant before fulfillment.',
  'OrganizationStripeRepository.configure': 'Organization owner configuration transaction; locks this organization and mode, then this organization, rechecks ownership, status and inheritance, and writes only this organization and mode.',
  'OrganizationStripeRepository.reconcileConfiguration': 'Called only by an organization owner configuration whose save failed; under the lock of this organization and mode it reads that operation\'s audit row of this organization and this organization and mode\'s slot.',
  'OrganizationStripeRepository.sweep': 'Called only after an organization owner configuration or removal committed; under the lock of this organization and mode it reads only this organization and mode\'s slot.',
  'OrganizationStripeRepository.remove': 'Organization owner removal transaction; locks this organization and mode, then this organization, rechecks ownership and status, and refuses removal while a linked workspace inherits this mode.',
  'OrganizationSecretRepository.listByOrganization': 'Called only by listOrganizationSecrets after authorizeOrganization (organization:secret:read) for that organisation.',
  'OrganizationSecretRepository.set': 'Called only by setOrganizationSecret after authorizeOrganization (organization:secret:write) for that organisation.',
  'OrganizationSecretRepository.delete': 'Called only by deleteOrganizationSecret after authorizeOrganization (organization:secret:write) for that organisation.',
  'OrganizationMemberRepository.find': 'Membership lookup that builds the organisation context for authorizeOrganization; organizationContext keys it by the caller\'s own server-resolved session user id.',
  'OrganizationMemberRepository.listAccounts': 'Called only by listOrganizationMembers after authorizeOrganization (organization:member:read) for that organisation.',
  'OrganizationMemberRepository.listForUser': 'Called only by listOrganizations with the caller\'s own server-resolved session user id.',
  'OrganizationMemberRepository.addAccount': 'Called only by addOrganizationMember after authorizeOrganization (organization:member:write); the write re-checks in its transaction that the actor is still an owner of that organisation.',
  'OrganizationMemberRepository.changeRole': 'Called only by setOrganizationMemberRole after authorizeOrganization (organization:member:write); the write re-checks in its transaction that the actor is still an owner of that organisation.',
  'OrganizationMemberRepository.remove': 'Called only by removeOrganizationMember after authorizeOrganization (organization:member:write); the write re-checks in its transaction that the actor is still an owner of that organisation.',
  'OrganizationWorkspaceRepository.list': 'Called only by listOrganizationWorkspaces and getWorkspaceConfigSources after authorizeOrganization (organization:read) for that organisation.',
  'OrganizationAuditRepository.list': 'Called only by listOrganizationAuditEvents after authorizeOrganization (organization:audit:read) for that organisation.',
};

export const NON_DATA_PORTS: Readonly<Record<string, string>> = {
  AuthenticationMethodsProps: 'UI component callbacks with no persistence access.',
  InlineConfirmLock: 'Checkout page confirmation lock shared by UI components, with no persistence access.',
  ApiClientOptions: 'HTTP client callback configuration with no persistence access.',
  ShopManagementClientOptions: 'Shop management HTTP client configuration with no persistence access.',
  ApiKeyCrypto: 'Cryptographic primitive with no persistence access.',
  SignInClientCrypto: 'Random identifier, secret and hash primitives with no persistence access.',
  HostChallengeCrypto: 'Random challenge and constant-time hash primitives with no persistence access.',
  HostControlResolver: 'DNS TXT lookups of registered return hosts with no workspace persistence access.',
  OAuth2Crypto: 'Random identifiers, hashes and constant-time comparisons with no persistence access.',
  OAuth2Signing: 'Issuer-wide cryptographic signing and public-key export with no persistence access.',
  BackfillCursorCodec: 'Cryptographic primitive with no persistence access.',
  ApnsSenderOptions: 'Push transport clock, origin and logging configuration with no persistence access.',
  AppDeps: 'Server composition callbacks with no direct persistence access.',
  AppErrorTelemetry: 'Request telemetry boundary with no persistence access.',
  AvatarImageProcessor: 'Image transform boundary operating on an already tenant-scoped storage configuration.',
  AuthE2eClient: 'Authentication test-driver boundary.',
  AuthSettings: 'Authentication-provider callback configuration.',
  AuthClientPort: 'Client-side authentication transport boundary.',
  AuthPort: 'Authentication-provider boundary whose records are platform identities.',
  SessionAuthenticationReader: 'Reads authentication evidence for the platform session ID already resolved for the caller.',
  BackgroundTicker: 'In-process ticker callback; the work it runs is scoped by its own use-case.',
  BackgroundTickers: 'In-process ticker lifecycle handle with no persistence access.',
  ChangeProposalWithdrawal: 'Decision time, actor and event-id source handed to a key revocation or purge that is already scoped to one tenant; no persistence access.',
  ChangeProposalPostCommitEffects: 'In-memory collector of the effects one change proposal transaction runs after COMMIT, with no persistence access.',
  ChangeProposalOperationDefinition: 'Registry entry of one proposable operation; its snapshot reads and live run go through the tenant-scoped repositories of the transaction it is handed.',
  ChangeProposalOperationEntry: 'Registry entry that parses a proposal input; no persistence access of its own.',
  FakeChangeProposalStore: 'In-memory test double whose seeding helper writes no persistent data.',
  SurfaceScenario: 'Test fixture naming the host each surface is expected on, with no persistence access.',
  FakeObjectStorage: 'In-memory object storage test double; its fault switch and key listing read no persistent data.',
  InputParser: 'Schema parsing boundary with no persistence access.',
  PreparedChangeProposalOperation: 'One parsed proposal operation; its snapshot reads and live run go through the tenant-scoped repositories of the transaction it is handed.',
  BunnyTokenSigner: 'Media token-signing boundary with no persistence access.',
  CliAuthAdapter: 'CLI authentication transport boundary.',
  Clock: 'Time source with no persistence access.',
  CheckoutTestTokenCodec: 'Token generation and hashing with no persistence access.',
  RateProviderHttpResponse: 'Outbound rate-provider response handle with no persistence access.',
  RateProviderPort: 'Outbound rate-provider boundary with no persistence access.',
  HtmlToText: 'Pure HTML conversion with no persistence access.',
  MarketingWaiter: 'Pacing timer with no persistence access.',
  ContentHash: 'Hashing primitive with no persistence access.',
  CreateInpostShipmentDeps: 'Use-case polling wait callback with no persistence access.',
  CursorQueryDescriptor: 'Client query descriptor: cursor bookkeeping over an already tenant-scoped route.',
  DevMarketingScheduler: 'Development scheduler control boundary.',
  DiscussionLinkPort: 'URL construction boundary with no persistence access.',
  DownloadCopyCrypto: 'Random identifier and content hashing primitives with no persistence access.',
  DownloadPersonaliser: 'Metadata transform boundary operating only on supplied bytes with no persistence access.',
  DnsResolver: 'DNS lookup and cancellation boundary; it never accesses application persistence.',
  DomainDnsQueries: 'Public DNS proof and routing observations, with no access to tenant persistence.',
  DomainDnsTransports: 'DNS resolver and transport factory with no tenant data access.',
  DomainProvisionState: 'External domain-provider response shape with no persistence access.',
  ProbeRequest: 'One outbound HTTP request handle with no tenant data access.',
  DispatchOrderRefundJobsDeps: 'Use-case email dispatch callback.',
  DrainableServer: 'In-process HTTP listener handle the shutdown drain closes, with no persistence access.',
  DomainProvisioner: 'External domain-provider control-plane boundary.',
  FanoutPlan: 'Resolved fan-out description whose reader is already bound to one tenant.',
  EmailPort: 'Email delivery boundary with no persistence access.',
  Fa3Validator: 'Invoice validation boundary with no persistence access.',
  FreeCheckoutFulfilmentDeps: 'Use-case fulfilment callback that receives the whole tenant record it fulfils for.',
  FulfillEnrollmentDeps: 'Use-case email dispatch callback.',
  GoogleIdentityApi: 'Browser identity prompt boundary with no tenant data access.',
  IdGenerator: 'Identifier source with no persistence access.',
  SeedUsers: 'Platform identity fixtures: seeded users exist before any tenant grant.',
  SmokeTenantSeedOptions: 'Seed fixture configuration bound to one hard-coded tenant.',
  ImpersonationTokenCodec: 'Cryptographic primitive with no persistence access.',
  EmailChangeTokenCodec: 'Cryptographic primitive with no persistence access.',
  ConfirmEmailChangeDeps: 'Use-case email dispatch callback.',
  ImportAuthGateway: 'Authentication import boundary.',
  ImportRunOptions: 'Import clock callback configuration.',
  InvoicingPort: 'External invoicing-provider boundary.',
  KsefAppDeps: 'Server composition dispatch callback.',
  KsefClientPort: 'External KSeF API boundary.',
  KsefClientOptions: 'KSeF client clock and wait callback configuration.',
  KsefDispatcher: 'KSeF job dispatch boundary.',
  KsefDispatchLogger: 'KSeF operational logging boundary.',
  KsefInvoicePdf: 'Invoice rendering boundary with no persistence access.',
  MarketingAppDeps: 'Server composition dispatch callbacks.',
  MarketingSignupDeps: 'Use-case email dispatch callback with no direct persistence access.',
  MarketingTickFailures: 'In-memory failure collector for one scheduled marketing pass; each tenant entry carries its tenant id.',
  MemberEmailReassignmentDeps: 'Use-case email dispatch callback.',
  NativeValidationLocalizer: 'Browser form validation message boundary with no persistence access.',
  NotificationChannelPort: 'Notification delivery boundary with no persistence access.',
  NotificationStreamSource: 'Browser event-stream boundary.',
  NotificationsStreamHandle: 'Browser event-stream lifecycle handle.',
  NotificationsStreamOptions: 'Browser event-stream callback configuration.',
  StaleChunkReloadTarget: 'Browser window event and reload surface with no tenant data access.',
  OrderRefundDispatchTrigger: 'Use-case refund dispatch callback with no persistence access.',
  PaymentEventRejectionDeps: 'Use-case email dispatch callback and operator logger.',
  PaymentProvider: 'External payment-provider boundary.',
  PendingWork: 'In-process handle on work the shutdown drain waits for, with no persistence access.',
  CertificateAdmissionLookupTask: 'In-memory certificate-admission queue state; resolve only settles a boolean promise and never accesses persistence.',
  PersonalisationSlots: 'Instance-local memory reservations with no persistence or tenant data access.',
  PgRealtimeBus: 'Ephemeral event-delivery boundary with no persistence access.',
  PgRealtimeBusOptions: 'Realtime transport connection settings and error callback.',
  PickupPointDirectory: 'External InPost points lookup of public carrier data, the same for every tenant, with no persistence access.',
  ProposedFileHandle: 'Local file handle of a CLI download with no persistence access.',
  PushSenderPort: 'Push delivery transport for devices already listed for one tenant, with no persistence access.',
  ProposedFileSystem: 'Local file system of a CLI download with no persistence access.',
  PublicMarketingMessages: 'Localized message formatter callbacks.',
  QuarantinedImageWrite: 'Object-storage callbacks of one quarantined image insert; the caller binds them to the object of the tenant and key it inserts for, and they have no persistence access.',
  RawSesClient: 'External SES API boundary.',
  RealtimeBusPort: 'Ephemeral event-delivery boundary with no persistence access.',
  RealtimeNotifyDb: 'Realtime NOTIFY execution boundary; the tenant scope is the channel name.',
  ResendHttpClient: 'External Resend API transport boundary.',
  ResendHttpResponse: 'External Resend API response boundary.',
  ScopedSubscribers: 'In-memory listener registry with no persistence access.',
  SecretCrypto: 'Cryptographic primitive with no persistence access.',
  SesSender: 'External SES delivery boundary.',
  SesMarketingQuotaReader: 'External SES quota boundary.',
  SesMarketingSender: 'External SES delivery boundary.',
  SesOnboardingControlPlane: 'External SES and SNS control-plane boundary.',
  ShipOrderDeps: 'Use-case email dispatch callback.',
  FurgonetkaProvider: 'External Furgonetka API boundary; callers resolve tenant credentials and the fake scopes its map clients by tenant and slot.',
  FurgonetkaQuoteProvider: 'External Furgonetka API boundary; each operation uses the tenant and company bound to the supplied provider account.',
  FurgonetkaQuoteSigner: 'Cryptographic primitive with no persistence access.',
  ShipxClient: 'External InPost ShipX API boundary; callers resolve tenant credentials.',
  ShopMachineRouteFields: 'Route registration descriptor; its handler receives a request whose workspace the shop key authenticator already resolved.',
  ShipxIntegrationDeps: 'Server composition polling wait callback.',
  ShutdownPlan: 'Process shutdown callbacks with no persistence access.',
  SmtpTransport: 'External SMTP delivery boundary.',
  SnsSubscriptionOperations: 'External SNS subscription boundary.',
  SnsVerifier: 'External SNS verification boundary.',
  StorageProvider: 'Object-storage signing and I/O boundary; callers resolve tenant credentials and object keys.',
  StorageProviderOptions: 'Object-storage adapter callbacks and probe configuration with no persistence access.',
  StorageResponse: 'External object-storage response boundary.',
  StripePaymentProviderConfig: 'External Stripe client configuration and factory callback.',
  StripeCheckoutBillingReaderConfig: 'External Stripe client configuration and factory callback; the reader takes tenantId and resolves that tenant key itself.',
  StripePaymentCountryReaderConfig: 'External Stripe client configuration and factory callback; the reader takes tenantId and resolves that tenant key itself.',
  InvoiceExchangeRatePort: 'Public NBP exchange-rate tables, the same for every tenant, with no persistence access.',
  ViesPort: 'Public EU VIES VAT-number check, the same for every tenant, with no persistence access.',
  StaffRefundDeps: 'Use-case refund dispatch callback.',
  SupportMessageDeps: 'Use-case email dispatch callback.',
  TestDatabase: 'Test-only ephemeral database handle with no tenant data.',
  TokenGenerator: 'Token source with no persistence access.',
  TransactionalEmailSender: 'Transactional email delivery boundary.',
  VatRegister: 'External public VAT register lookup, the same for every tenant, with no application persistence access.',
  VideoLibraryPort: 'External video-library boundary.',
};

const appRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const defaultRoots = ['core', 'adapters', 'apps'].map((path) => join(appRoot, path));

const propertyName = (name: ts.PropertyName | ts.BindingName | undefined): string | null => {
  if (name === undefined) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
};

const callableParameters = (member: ts.TypeElement): readonly ts.ParameterDeclaration[] | null => {
  if (ts.isMethodSignature(member)) return member.parameters;
  if (ts.isPropertySignature(member) && member.type !== undefined && ts.isFunctionTypeNode(member.type)) {
    return member.type.parameters;
  }
  return null;
};

const methodName = (member: ts.TypeElement, sourceFile: ts.SourceFile): string => {
  if (ts.isMethodSignature(member) || ts.isPropertySignature(member)) {
    return propertyName(member.name) ?? member.name.getText(sourceFile);
  }
  return member.getText(sourceFile);
};

const hasRequiredTenantIdProperty = (
  type: ts.TypeNode | undefined,
  declarations: ReadonlyMap<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  seen = new Set<string>(),
): boolean => {
  if (type === undefined) return false;
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    const name = type.typeName.text;
    if (seen.has(name)) return false;
    const declaration = declarations.get(name);
    if (declaration === undefined) return false;
    const nextSeen = new Set(seen).add(name);
    if (ts.isInterfaceDeclaration(declaration)) {
      return declaration.members.some(
        (member) =>
          ts.isPropertySignature(member)
          && propertyName(member.name) === 'tenantId'
          && member.questionToken === undefined
          && member.type?.kind === ts.SyntaxKind.StringKeyword,
      ) || declaration.heritageClauses?.some(
        (clause) => clause.types.some(
          (entry) => hasRequiredTenantIdProperty(entry, declarations, nextSeen),
        ),
      ) === true;
    }
    return hasRequiredTenantIdProperty(declaration.type, declarations, nextSeen);
  }
  if (ts.isIntersectionTypeNode(type)) {
    return type.types.some((entry) => hasRequiredTenantIdProperty(entry, declarations, seen));
  }
  return ts.isTypeLiteralNode(type)
    && type.members.some(
      (member) =>
        ts.isPropertySignature(member)
        && propertyName(member.name) === 'tenantId'
        && member.questionToken === undefined
        && member.type?.kind === ts.SyntaxKind.StringKeyword,
    );
};

const tenantScoped = (
  parameters: readonly ts.ParameterDeclaration[],
  declarations: ReadonlyMap<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
): boolean => {
  const first = parameters[0];
  if (
    first === undefined
    || first.questionToken !== undefined
    || first.initializer !== undefined
    || first.dotDotDotToken !== undefined
  ) {
    return false;
  }
  return (
    propertyName(first.name) === 'tenantId'
      ? first.type?.kind === ts.SyntaxKind.StringKeyword
      : hasRequiredTenantIdProperty(first.type, declarations)
  );
};

const typeLiteralMembers = (type: ts.TypeNode): readonly ts.TypeElement[] => {
  if (ts.isTypeLiteralNode(type)) return type.members;
  if (ts.isIntersectionTypeNode(type)) return type.types.flatMap(typeLiteralMembers);
  return [];
};

const declarationMembers = (
  statement: ts.Statement,
): { members: readonly ts.TypeElement[]; name: string } | null => {
  if (ts.isInterfaceDeclaration(statement)) {
    return { members: statement.members, name: statement.name.text };
  }
  if (ts.isTypeAliasDeclaration(statement)) {
    const members = typeLiteralMembers(statement.type);
    if (members.length > 0) return { members, name: statement.name.text };
  }
  return null;
};

type ImplementedFunction =
  | ts.ArrowFunction
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.MethodDeclaration;

const implementedFunction = (node: ts.Node): node is ImplementedFunction =>
  ts.isArrowFunction(node)
  || ts.isFunctionDeclaration(node)
  || ts.isFunctionExpression(node)
  || ts.isMethodDeclaration(node);

const functionName = (node: ImplementedFunction, sourceFile: ts.SourceFile): string => {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) {
    return propertyName(parent.name) ?? parent.name.getText(sourceFile);
  }
  return node.name === undefined ? '<anonymous>' : node.name.getText(sourceFile);
};

const ignoresTenantParameter = (node: ImplementedFunction): boolean => {
  if (node.body === undefined) return false;
  const first = node.parameters[0];
  if (first === undefined || !ts.isIdentifier(first.name)) return false;
  const parameterName = first.name.text;
  if (parameterName !== 'tenantId' && parameterName !== '_tenantId') return false;
  let used = false;
  const visit = (child: ts.Node): void => {
    if (child !== first.name && ts.isIdentifier(child) && child.text === parameterName) used = true;
    ts.forEachChild(child, visit);
  };
  visit(node.body);
  return !used;
};

export const auditTenantRepositoryScopes = (
  sources: readonly TenantScopeSource[],
  exceptions: Readonly<Record<string, string>> = TENANT_SCOPE_EXCEPTIONS,
  excludedPorts: Readonly<Record<string, string>> = NON_DATA_PORTS,
  reportAllStale = true,
): TenantScopeAudit => {
  const methods: TenantRepositoryMethod[] = [];
  const scoped: TenantRepositoryMethod[] = [];
  const approved: TenantRepositoryMethod[] = [];
  const ignoredTenantParameters: TenantRepositoryMethod[] = [];
  const violations: TenantRepositoryMethod[] = [];
  const seenExceptions = new Set<string>();
  const seenExcludedPorts = new Set<string>();
  const seenDeclarations = new Set<string>();

  for (const input of sources) {
    const sourceFile = ts.createSourceFile(
      input.file,
      input.source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const declarations = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
    for (const statement of sourceFile.statements) {
      if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
        declarations.set(statement.name.text, statement);
      }
    }
    if (input.file.startsWith('adapters/')) {
      const visit = (node: ts.Node): void => {
        if (implementedFunction(node) && ignoresTenantParameter(node)) {
          const location = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          const method = functionName(node, sourceFile);
          ignoredTenantParameters.push({
            file: input.file,
            line: location.line + 1,
            method,
            repository: input.file,
            subject: `${input.file}.${method}`,
          });
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
    for (const statement of sourceFile.statements) {
      const declaration = declarationMembers(statement);
      if (declaration === null) continue;
      seenDeclarations.add(declaration.name);
      const excluded = declaration.name in excludedPorts;
      if (excluded) seenExcludedPorts.add(declaration.name);
      for (const member of declaration.members) {
        const parameters = callableParameters(member);
        if (parameters === null) continue;
        if (excluded) continue;
        const method = methodName(member, sourceFile);
        const subject = `${declaration.name}.${method}`;
        const location = sourceFile.getLineAndCharacterOfPosition(member.getStart(sourceFile));
        const found = {
          file: input.file,
          line: location.line + 1,
          method,
          repository: declaration.name,
          subject,
        };
        methods.push(found);
        if (tenantScoped(parameters, declarations)) {
          scoped.push(found);
        } else if (subject in exceptions) {
          approved.push(found);
          seenExceptions.add(subject);
        } else {
          violations.push(found);
        }
      }
    }
  }

  return {
    excludedPorts: [...seenExcludedPorts].sort(),
    exceptions: approved,
    ignoredTenantParameters,
    methods,
    scoped,
    staleExcludedPorts: Object.keys(excludedPorts).filter(
      (name) => !seenExcludedPorts.has(name) && (reportAllStale || seenDeclarations.has(name)),
    ),
    staleExceptions: Object.keys(exceptions).filter((subject) => {
      const declaration = subject.split('.')[0] ?? '';
      return !seenExceptions.has(subject) && (reportAllStale || seenDeclarations.has(declaration));
    }),
    violations,
  };
};

const sourceFiles = (path: string): string[] => {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) return sourceFiles(child);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts') || entry.name.endsWith('.d.ts')) {
      return [];
    }
    return [child];
  });
};

export const collectTenantScopeSources = (
  paths: readonly string[] = defaultRoots,
): TenantScopeSource[] =>
  paths.flatMap((path) =>
    sourceFiles(path).map((file) => ({
      file: relative(appRoot, file),
      source: readFileSync(file, 'utf8'),
    })),
  );

const invokedPath = process.argv[1];
if (invokedPath !== undefined && fileURLToPath(import.meta.url) === invokedPath) {
  const requestedPaths = process.argv.slice(2).map((path) => resolve(appRoot, path));
  const audit = auditTenantRepositoryScopes(
    collectTenantScopeSources(requestedPaths.length > 0 ? requestedPaths : undefined),
    TENANT_SCOPE_EXCEPTIONS,
    NON_DATA_PORTS,
    requestedPaths.length === 0,
  );
  if (
    audit.violations.length > 0
    || audit.ignoredTenantParameters.length > 0
    || audit.staleExceptions.length > 0
    || audit.staleExcludedPorts.length > 0
  ) {
    process.stderr.write('tenant-scope-check: repository scope contract failed\n');
    for (const violation of audit.violations) {
      process.stderr.write(
        `  ${violation.file}:${String(violation.line)} ${violation.subject} must take tenantId as its first parameter\n`,
      );
    }
    for (const ignored of audit.ignoredTenantParameters) {
      process.stderr.write(
        `  ${ignored.file}:${String(ignored.line)} ${ignored.method} accepts tenantId but does not use it\n`,
      );
    }
    for (const exception of audit.staleExceptions) {
      process.stderr.write(`  stale exception: ${exception}\n`);
    }
    for (const port of audit.staleExcludedPorts) {
      process.stderr.write(`  stale non-data port: ${port}\n`);
    }
    process.exit(1);
  }
  process.stdout.write(
    `tenant-scope-check: OK — ${String(audit.methods.length)} method(s), ${String(audit.exceptions.length)} justified platform exception(s), ${String(audit.excludedPorts.length)} non-data port(s)\n`,
  );
}
