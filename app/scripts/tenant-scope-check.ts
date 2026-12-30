import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix, relative, resolve } from 'node:path';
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
  'TenantDomainRepository.withHostLock': 'The platform-wide hostname lock binds repositories and audit writes to one transaction and serializes attachment changes before a holder is known.',
  'TenantDomainRepository.findByDomain': 'Tenant resolution must look up a tenant before a tenant ID exists.',
  'TenantDomainRepository.findAnyByDomain': 'Domain uniqueness spans the platform, so the check runs before the owning tenant is known.',
  'TenantDomainRepository.listVerifiedDomains': 'Domain routing builds a platform-wide verified-domain index.',
  'TenantDomainRepository.listOldestPendingPerTenant': 'A platform worker leases pending domains across all tenants.',
  'TenantDomainRepository.listExpiredPending': 'The scheduled expiry scan discovers a bounded set across workspaces before deleting each through its tenant-scoped expiry method.',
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
  WholeValueDraftOptions: 'Settings panel comparison callbacks with no persistence access.',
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
  MigrationRunOptions: 'Migration runner configuration and progress notification callback with no repository access.',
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

const hasReason = (exceptions: Readonly<Record<string, string>>, subject: string): boolean =>
  Object.hasOwn(exceptions, subject) && exceptions[subject]?.trim() !== '';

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
      const excluded = hasReason(excludedPorts, declaration.name);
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
        } else if (hasReason(exceptions, subject)) {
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

export const WORKSPACE_STATEMENT_EXCEPTIONS: Readonly<Record<string, string>> = {
  'adapters/db/account-email-change.ts#applyInTransaction:select members': 'The sign-in address belongs to the account, so the change covers its rows in every workspace.',
  'adapters/db/account-email-change.ts#applyInTransaction:update members': 'The sign-in address belongs to the account, so the change covers its rows in every workspace.',
  'adapters/db/account-email-change.ts#applyInTransaction:delete member_sign_in_proofs': 'The sign-in address belongs to the account, so the change covers its rows in every workspace.',
  'adapters/db/account-email-change.ts#applyInTransaction:delete account_email_change_requests': 'The sign-in address belongs to the account, so the change covers its rows in every workspace.',
  'adapters/db/account-email-change.ts#createAccountEmailChangeRepository.replacePending:delete account_email_change_requests': 'An account has one pending address change across workspaces.',
  'adapters/db/account-email-change.ts#createAccountEmailChangeRepository.discardPending:delete account_email_change_requests': 'An account has one pending address change across workspaces.',
  'adapters/db/account-email-change.ts#createAccountEmailChangeRepository.findPending:select account_email_change_requests': 'The secret token hash finds the request before its workspace is known.',
  'adapters/db/account-email-change.ts#createAccountEmailChangeRepository.purgeExpiredBefore:delete account_email_change_requests': 'Scheduled purge of expired requests in every workspace.',
  'adapters/db/auto-invoice-jobs.ts#createAutoInvoiceJobRepository.claimDue:update auto_invoice_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/auto-invoice-jobs.ts#createAutoInvoiceJobRepository.claimDue:select auto_invoice_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/change-proposal-images.ts#createQuarantinedImageLocks.claimPublications:select change_proposal_image_publications': 'Every branch built by publicationOf has the workspace condition; an empty list returns earlier.',
  'adapters/db/change-proposal-images.ts#createQuarantinedImageRepository.markReleaseAttempted:update change_proposal_images': 'Every branch built by imageOfKey has the workspace condition; an empty list returns earlier.',
  'adapters/db/change-proposal-images.ts#createQuarantinedImageRepository.listTenantIdsToSweep:select change_proposal_images': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/change-proposal-images.ts#createQuarantinedImageRepository.listTenantIdsWithUploadsBefore:select change_proposal_image_uploads': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/change-proposal-images.ts#createQuarantinedImageRepository.listTenantIdsWithPublicationsBefore:select change_proposal_image_publications': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/checkout-test-tokens.ts#createCheckoutTestTokenRepository.purgeExpiredBefore:delete checkout_test_tokens': 'Scheduled purge of expired tokens in every workspace.',
  'adapters/db/consent-evidence-retention.ts#createConsentEvidenceRetentionRepository.listExpiredTenantIds:select consents': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/consent-evidence-retention.ts#createConsentEvidenceRetentionRepository.listExpiredTenantIds:select marketing_consents': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.enqueue:select email_outbox': 'Compares the workspace of the message, or its absence for a platform message.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.claimBatch:update email_outbox': 'Recovers only stale row ids selected and locked by the same transaction across workspaces.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.claimBatch:select email_outbox': 'The platform worker selects bounded stale leases across workspaces with skip-locked row locks.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.claimBatch:select email_outbox (2)': 'The platform worker locks exhausted ambiguous queued rows across workspaces before sending.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.claimBatch:select email_outbox (3)': 'The platform worker claims due work across workspaces.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.claimBatch:update email_outbox (2)': 'Finalizes only a capped row selected and locked by the same transaction.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.claimBatch:update email_outbox (3)': 'Marks only due row ids selected and locked by this claim across workspaces.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.markSent:select email_outbox': 'The platform worker settles the message it claimed, by its id.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.markSent:update email_outbox': 'The platform worker settles the message it claimed, by its id.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.markFailed:select email_outbox': 'The platform worker settles the message it claimed, by its id.',
  'adapters/db/email-outbox.ts#createEmailOutboxRepository.markFailed:update email_outbox': 'The platform worker settles the message it claimed, by its id.',
  'adapters/db/email-send-erasure.ts#cancelErasedOwnerOutboxSends:update email_outbox': 'The platform worker passes only the ids of messages it claimed.',
  'adapters/db/free-checkout-fulfilments.ts#createFreeCheckoutFulfilmentRepository.claimDue:select free_checkout_fulfilments': 'The platform worker claims due work across workspaces.',
  'adapters/db/free-checkout-fulfilments.ts#createFreeCheckoutFulfilmentRepository.countDue:select free_checkout_fulfilments': 'The platform worker counts due work across workspaces.',
  'adapters/db/furgonetka-settings.ts#organizationInheritsFurgonetka:select tenant_config_sources': 'Restricted to the workspaces of one organization.',
  'adapters/db/furgonetka-settings.ts#sanitizeFurgonetkaConnections:select furgonetka_slots': 'Staging sanitization visits the carrier slots of every workspace.',
  'adapters/db/furgonetka-tracking.ts#createFurgonetkaTrackingRepository.findWebhook:select furgonetka_slots': 'The secret webhook hash finds the workspace.',
  'adapters/db/furgonetka-tracking.ts#createFurgonetkaTrackingRepository.enqueue:select order_shipments': 'Restricted to the workspaces of one organization.',
  'adapters/db/furgonetka-tracking.ts#createFurgonetkaTrackingRepository.enqueue:update order_shipments': 'Updates the ids just selected among the workspaces of one organization.',
  'adapters/db/furgonetka-tracking.ts#createFurgonetkaTrackingRepository.listDue:select order_shipments': 'The platform worker claims due work across workspaces.',
  'adapters/db/furgonetka-tracking.ts#createFurgonetkaTrackingRepository.listDue:select order_shipments (2)': 'The platform worker claims due work across workspaces.',
  'adapters/db/impersonation.ts#createImpersonationSessionRepository.listLapsedTenantIds:select impersonation_sessions': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/key-download-files.ts#createKeyDownloadFileRepository.listTenantIdsToSweep:select change_proposal_download_uploads': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/key-download-files.ts#createKeyDownloadFileRepository.listTenantIdsToSweep:select change_proposal_download_files': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/key-download-files.ts#createKeyDownloadFileRepository.listTenantIdsToSweep:select change_proposal_download_deletions': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/key-download-files.ts#createKeyDownloadFileRepository.listTenantIdsToSweep:select change_proposal_download_upload_events': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/ksef-repositories.ts#createKsefSubmissionJobRepository.claimDue:update ksef_submission_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/ksef-repositories.ts#createKsefSubmissionJobRepository.claimDue:select ksef_submission_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/marketing-contact-import-repository.ts#createMarketingDirectoryJobs.tenantIds:select marketing_contact_imports': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/marketing-contact-import-repository.ts#createMarketingDirectoryJobs.tenantIds:select marketing_member_sync_jobs': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/marketing-outbox.ts#createMarketingOutboxRepository.listTenantIds:select marketing_outbox': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/marketing-repositories.ts#listSesMaintenanceTenantIds:select tenant_ses_settings': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/marketing-repositories.ts#createMarketingJobRepository.listRetentionTenantIds:select marketing_consents': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/marketing-repositories.ts#createMarketingJobRepository.listRetentionTenantIds:select campaign_sends': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/marketing-repositories.ts#createMarketingJobRepository.listRetentionTenantIds:select marketing_idempotency_keys': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/marketing-repositories.ts#createMarketingJobRepository.listRunnableCampaigns:select campaigns': 'The platform scheduler lists the campaigns to run, with their workspaces.',
  'adapters/db/marketing-repositories.ts#createTenantSesSettingsRepository.findByWebhookToken:select tenant_ses_settings': 'The secret webhook token finds the workspace.',
  'adapters/db/marketing-repositories.ts#createTenantSesSettingsRepository.upsertIfSesStateMatches:select tenant_ses_settings': 'Checks sender claims of the other workspaces in the same organization.',
  'adapters/db/marketing-repositories.ts#createAutomationIdempotencyRepository.sweepExpired:delete marketing_idempotency_keys': 'Scheduled purge of expired keys in every workspace.',
  'adapters/db/marketing-sns-inbox.ts#createMarketingSnsInboxRepository.listTenantIds:select marketing_sns_inbox': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/meta-capi.ts#createMetaCapiRepository.listDueTenantIds:select meta_capi_outbox': 'The platform sweep lists the workspaces that have work and reads nothing else.',
  'adapters/db/notification-fanout-jobs.ts#createNotificationFanoutJobRepository.claimDue:select notification_fanout_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/notification-fanout-jobs.ts#createNotificationFanoutJobRepository.claimDue:update notification_fanout_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/oauth2.ts#selectClient:select sign_in_clients': 'The public client id finds the client before its workspace is known; every other call passes the workspace.',
  'adapters/db/oauth2.ts#purgeExpiredRequests:select oauth_authorization_requests': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredRequests:delete oauth_authorization_requests': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCodes.tokensForCode:select oauth_access_tokens': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCodes:select oauth_authorization_codes': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCodes:select oauth_access_tokens': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCodes:delete oauth_access_tokens': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCodes:select oauth_authorization_codes (2)': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCodes:delete oauth_authorization_codes': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCredentials:select oauth_authorization_codes': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCredentials:select oauth_access_tokens': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#purgeExpiredCredentials:delete oauth_access_tokens': 'Purges expired sign-in state in every workspace.',
  'adapters/db/oauth2.ts#createOAuth2Repository.findRequestTenant:select oauth_authorization_requests': 'The random request id finds the workspace.',
  'adapters/db/oauth2.ts#createOAuth2Repository.findAccessToken:select oauth_access_tokens': 'The secret token hash finds the workspace.',
  'adapters/db/oauth2.ts#removeCopiedSignInState:update sign_in_clients': 'Staging sanitization clears copied sign-in state of every workspace.',
  'adapters/db/oauth2.ts#removeCopiedSignInState:update sign_in_clients (2)': 'Staging sanitization clears copied sign-in state of every workspace.',
  'adapters/db/oauth2.ts#removeCopiedSignInState:delete oauth_authorization_requests': 'Staging sanitization clears copied sign-in state of every workspace.',
  'adapters/db/oauth2.ts#removeCopiedSignInState:delete oauth_authorization_codes': 'Staging sanitization clears copied sign-in state of every workspace.',
  'adapters/db/oauth2.ts#removeCopiedSignInState:delete oauth_access_tokens': 'Staging sanitization clears copied sign-in state of every workspace.',
  'adapters/db/order-refund-jobs.ts#createOrderRefundJobRepository.claimDue:update order_refund_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/order-refund-jobs.ts#createOrderRefundJobRepository.claimDue:select order_refund_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/order-refund-jobs.ts#createOrderRefundJobRepository.countDue:select order_refund_jobs': 'The platform worker counts due work across workspaces.',
  'adapters/db/order-vat-decisions.ts#storedDecision:select order_vat_decisions': 'The caller refuses a decision that belongs to another workspace.',
  'adapters/db/organization-storage.ts#countInheritingWorkspaces:select tenant_config_sources': 'Restricted to the workspaces of one organization.',
  'adapters/db/organization-stripe.ts#readRows:select tenant_config_sources': 'Restricted to the workspaces of one organization.',
  'adapters/db/organizations.ts#inheritsGroup:select tenant_config_sources': 'Restricted to the workspaces of one organization.',
  'adapters/db/organizations.ts#clearInheritedSesVerification:select tenant_config_sources': 'Restricted to the workspaces of one organization.',
  'adapters/db/provider-customer-owners.ts#createProviderCustomerOwnerRepository.claimStripeCustomer:select provider_customer_owners': 'Answers only whether the customer belongs to another workspace.',
  'adapters/db/push-devices.ts#createPushDeviceRepository.register:delete push_devices': "Removes the person's own device from their other workspaces.",
  'adapters/db/push-devices.ts#createPushDeviceRepository.removeForUser:delete push_devices': "Removes the person's own device by its token, in any workspace.",
  'adapters/db/refund-job-queue.ts#createRefundJobQueue.claimDue:update order_refund_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/refund-job-queue.ts#createRefundJobQueue.claimDue:update order_staff_refunds': 'The platform worker claims due work across workspaces.',
  'adapters/db/refund-job-queue.ts#createRefundJobQueue.claimDue:select order_refund_jobs': 'The platform worker claims due work across workspaces.',
  'adapters/db/refund-job-queue.ts#createRefundJobQueue.claimDue:select order_staff_refunds': 'The platform worker claims due work across workspaces.',
  'adapters/db/refund-job-queue.ts#createRefundJobQueue.countDue:select order_refund_jobs': 'The platform worker counts due work across workspaces.',
  'adapters/db/refund-job-queue.ts#createRefundJobQueue.countDue:select order_staff_refunds': 'The platform worker counts due work across workspaces.',
  'adapters/db/repositories.ts#createAccountAvatarTenantReader.listTenantIdsForUser:select members': "Lists the person's own workspaces.",
  'adapters/db/repositories.ts#createMemberErasureRepository.pseudonymize:select members': 'Counts the links that still hold the account in any workspace.',
  'adapters/db/repositories.ts#createMemberErasureRepository.pseudonymize:select tenant_admins': 'Counts the links that still hold the account in any workspace.',
  'adapters/db/repositories.ts#createMemberErasureRepository.pseudonymize:select tenant_admin_invitations': 'Counts the links that still hold the account in any workspace.',
  'adapters/db/repositories.ts#createCertificateAdmissionDirectory.readSnapshot:select tenant_domains': 'Certificate admission needs the verified hosts of every workspace.',
  'adapters/db/repositories.ts#createTenantSecretScan.listAll:select tenant_secrets': 'Staging sanitization checks the secrets of every workspace.',
  'adapters/db/repositories.ts#createTenantSecretScan.deleteById:select tenant_secrets': 'Staging sanitization checks the secrets of every workspace.',
  'adapters/db/repositories.ts#createTenantSecretScan.deleteById:delete tenant_secrets': 'Staging sanitization checks the secrets of every workspace.',
  'adapters/db/repositories.ts#createTenantDomainRepository.findByDomain:select tenant_domains': 'The host finds the workspace.',
  'adapters/db/repositories.ts#createTenantDomainRepository.findAnyByDomain:select tenant_domains': 'The host finds the workspace.',
  'adapters/db/repositories.ts#createTenantDomainRepository.insert:select tenant_domains': 'Hostname uniqueness spans workspaces; reclamation discovers the old holder before taking its workspace and domain locks and rechecking expiry.',
  'adapters/db/repositories.ts#createTenantDomainRepository.listExpiredPending:select tenant_domains': 'The scheduled expiry scan discovers a bounded set across workspaces; deletion then requires each holder tenant ID.',
  'adapters/db/repositories.ts#createTenantDomainRepository.listVerifiedDomains:select tenant_domains': 'Lists the verified hosts of every workspace for the platform.',
  'adapters/db/repositories.ts#createTenantDomainRepository.listOldestPendingPerTenant:select tenant_domains': 'The platform sweep checks the oldest pending host of every workspace.',
  'adapters/db/repositories.ts#createTenantDomainRepository.listOldestPendingPerTenant:select tenant_domains (2)': 'The platform sweep checks the oldest pending host of every workspace.',
  'adapters/db/reseed-run.ts#runReseed:select scheduler_run_tenants': 'Looks for a workspace outside the demo fixtures before a run is deleted.',
  'adapters/db/reseed-run.ts#runReseed.wipeTenantTable:delete table': 'The table is a parameter; the condition names the demo workspaces.',
  'adapters/db/scheduler-runs.ts#createSchedulerRunRepository.filtersFor:select campaign_sends': 'The workspace is optional; only the platform-wide run list omits it.',
  'adapters/db/scheduler-runs.ts#createSchedulerRunRepository.getWithTenants:select scheduler_run_tenants': 'Platform-wide run detail behind the scheduler secret.',
  'adapters/db/seed-data.ts#applySeed:update orders': 'Changes one demo order by its fixed id.',
  'adapters/db/send-ownership-backfill.ts#backfillTable:update email_outbox': 'The condition is written on the table parameter, which is the same table.',
  'adapters/db/send-ownership-backfill.ts#backfillTable:update campaign_sends': 'The condition is written on the table parameter, which is the same table.',
  'adapters/db/shipment-tracking.ts#createShipmentTrackingRepository.listDueShipx:select order_shipments': 'The platform worker claims due work across workspaces.',
  'adapters/db/shipment-tracking.ts#createShipmentTrackingRepository.findShipxWebhook:select shipx_tracking_webhooks': 'The secret webhook hash finds the workspace.',
  'adapters/db/sign-in-client-host-exclusion.ts#signInClientHostExclusion:select tenant_domains': 'Answers only whether any workspace serves the host.',
  'adapters/db/sign-in-clients.ts#createActivationRepository.findActivationTenant:select sign_in_clients': 'The platform owner opens a client by its id, which finds the workspace.',
  'adapters/db/sign-in-clients.ts#createActivationRepository.listPendingActivation:select sign_in_clients': 'Platform approval queue behind the activation capability.',
  'adapters/db/smoke-tenant-reseed.ts#runSmokeTenantReseed.wipeTenantTable:delete table': 'The table is a parameter; the condition names the smoke workspace.',
  'adapters/db/stock.ts#createStockRepository.releaseExpired:select stock_reservations': 'The workspace is optional; only the platform sweep omits it.',
  'adapters/db/stripe-webhook-ownership.ts#createStripeWebhookOwnershipReader.hasForeignOwner:select provider_customer_owners': 'Answers only whether another workspace owns the payment object.',
  'adapters/db/stripe-webhook-ownership.ts#createStripeWebhookOwnershipReader.hasForeignOwner:select members': 'Answers only whether another workspace owns the payment object.',
  'adapters/db/stripe-webhook-ownership.ts#createStripeWebhookOwnershipReader.hasForeignOwner:select member_subscriptions': 'Answers only whether another workspace owns the payment object.',
  'adapters/db/stripe-webhook-ownership.ts#createStripeWebhookOwnershipReader.hasForeignOwner:select orders': 'Answers only whether another workspace owns the payment object.',
  'adapters/db/surface-assignment-repository.ts#createStudioReachabilityRepository.listLeastRecentlyChecked:select surface_assignments': 'The platform sweep picks the hosts to check in every workspace.',
  'adapters/db/telemetry-outbox.ts#createTelemetryOutbox.status:select telemetry_accounting': 'The platform-wide total only decides whether admission is paused.',
  'adapters/db/telemetry-outbox.ts#createTelemetryTenantDirectory.listTenantIds:select telemetry_connections': 'The platform sweep lists the workspaces that have work and reads nothing else.',
};

type StatementKind = 'delete' | 'select' | 'update';

export interface WorkspaceStatement {
  file: string;
  kind: StatementKind;
  line: number;
  subject: string;
  table: string;
}

export interface WorkspaceStatementAudit {
  exceptions: WorkspaceStatement[];
  scoped: WorkspaceStatement[];
  staleExceptions: string[];
  violations: WorkspaceStatement[];
  workspaceTables: string[];
}

interface TableDefinition {
  name: string;
  workspaceColumn: string | null;
}

interface TableReference extends TableDefinition {
  source: ts.Symbol;
}

interface WorkspaceCondition {
  comparedSource: ts.Symbol | null;
  source: ts.Symbol;
}

interface Binding {
  bindings: Bindings;
  expression: ts.Expression;
}

type Bindings = ReadonlyMap<ts.Symbol, Binding>;

interface StatementChain {
  calls: ReadonlyArray<{ arguments: readonly ts.Expression[]; name: string }>;
  end: ts.Expression;
}

type LocalFunction = ts.ArrowFunction | ts.FunctionDeclaration | ts.FunctionExpression;

const WORKSPACE_COLUMN = 'tenant_id';
const WORKSPACE_TABLE = { column: 'id', name: 'tenants' };
const MAX_RESOLUTION_DEPTH = 24;
const NO_BINDINGS: Bindings = new Map();

const virtualPath = (file: string): string => `/${file}`;

const importedSourcePath = (specifier: string, importer: string): string | null => {
  if (specifier.startsWith('#')) return virtualPath(specifier.slice(1).replace(/\.js$/, '.ts'));
  if (specifier.startsWith('.')) return posix.join(posix.dirname(importer), specifier).replace(/\.js$/, '.ts');
  return null;
};

const programOf = (sources: readonly TenantScopeSource[]): ts.Program => {
  const contents = new Map(sources.map((input) => [virtualPath(input.file), input.source]));
  const host: ts.CompilerHost = {
    fileExists: (path) => contents.has(path),
    getCanonicalFileName: (path) => path,
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => '/lib.d.ts',
    getNewLine: () => '\n',
    getSourceFile: (path, languageVersion) => {
      const source = contents.get(path);
      return source === undefined ? undefined : ts.createSourceFile(path, source, languageVersion, true);
    },
    readFile: (path) => contents.get(path),
    resolveModuleNameLiterals: (literals, importer) => literals.map((literal) => {
      const path = importedSourcePath(literal.text, importer);
      return {
        resolvedModule: path !== null && contents.has(path)
          ? { extension: ts.Extension.Ts, resolvedFileName: path }
          : undefined,
      };
    }),
    useCaseSensitiveFileNames: () => true,
    writeFile: () => undefined,
  };
  return ts.createProgram({
    host,
    options: { module: ts.ModuleKind.ESNext, noLib: true, target: ts.ScriptTarget.Latest, types: [] },
    rootNames: [...contents.keys()],
  });
};

const unwrapped = (expression: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(expression)
  || ts.isNonNullExpression(expression)
  || ts.isAwaitExpression(expression)
  || ts.isSatisfiesExpression(expression)
    ? unwrapped(expression.expression)
    : expression;

const calledName = (expression: ts.Expression): string | null => {
  if (!ts.isCallExpression(expression)) return null;
  const callee = expression.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
};

const statementChain = (start: ts.Expression): StatementChain => {
  const calls: Array<{ arguments: readonly ts.Expression[]; name: string }> = [];
  let end = start;
  while (
    ts.isPropertyAccessExpression(end.parent)
    && end.parent.expression === end
    && ts.isCallExpression(end.parent.parent)
    && end.parent.parent.expression === end.parent
  ) {
    calls.push({ arguments: end.parent.parent.arguments, name: end.parent.name.text });
    end = end.parent.parent;
  }
  return { calls, end };
};

const startsWithSelect = (expression: ts.Expression): boolean => {
  if (!ts.isCallExpression(expression)) return false;
  if (/^select(Distinct(On)?)?$/.test(calledName(expression) ?? '')) return true;
  return ts.isPropertyAccessExpression(expression.expression)
    && startsWithSelect(expression.expression.expression);
};

const isLocalFunction = (node: ts.Node | undefined): node is LocalFunction =>
  node !== undefined
  && (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node));

const returnedExpressions = (body: ts.ConciseBody): Array<ts.Expression | undefined> => {
  if (!ts.isBlock(body)) return [body];
  const returned: Array<ts.Expression | undefined> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) returned.push(node.expression);
    if (!implementedFunction(node)) ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return returned;
};

const sharedByAll = (branches: readonly WorkspaceCondition[][]): WorkspaceCondition[] => {
  const [first, ...others] = branches;
  return (first ?? []).filter((condition) => others.every((branch) => branch.some(
    (other) => other.source === condition.source && other.comparedSource === condition.comparedSource,
  )));
};

const createStatementResolver = (checker: ts.TypeChecker) => {
  const symbolOf = (node: ts.Node): ts.Symbol | null => {
    const found = checker.getSymbolAtLocation(node);
    if (found === undefined) return null;
    return (found.flags & ts.SymbolFlags.Alias) === 0 ? found : checker.getAliasedSymbol(found);
  };

  const constantInitializer = (symbol: ts.Symbol): ts.Expression | null => {
    const declaration = symbol.valueDeclaration;
    return declaration !== undefined
      && ts.isVariableDeclaration(declaration)
      && ts.isVariableDeclarationList(declaration.parent)
      && (declaration.parent.flags & ts.NodeFlags.Const) !== 0
      && declaration.initializer !== undefined
      ? unwrapped(declaration.initializer)
      : null;
  };

  const localFunction = (callee: ts.Expression): LocalFunction | null => {
    const symbol = ts.isIdentifier(callee) ? symbolOf(callee) : null;
    if (symbol === null) return null;
    const declared = constantInitializer(symbol) ?? symbol.valueDeclaration;
    return isLocalFunction(declared) ? declared : null;
  };

  const isWorkspaceColumn = (initializer: ts.Expression): boolean => {
    if (!ts.isCallExpression(initializer)) return false;
    if (ts.isPropertyAccessExpression(initializer.expression)) return isWorkspaceColumn(initializer.expression.expression);
    const name = initializer.arguments[0];
    if (name !== undefined) return ts.isStringLiteral(name) && name.text === WORKSPACE_COLUMN;
    const body = localFunction(initializer.expression)?.body;
    return body !== undefined && returnedExpressions(body).some((value) => value !== undefined && isWorkspaceColumn(value));
  };

  const columnsLiteral = (input: ts.Expression): ts.ObjectLiteralExpression | null => {
    const expression = unwrapped(input);
    if (ts.isObjectLiteralExpression(expression)) return expression;
    const body = ts.isCallExpression(expression) ? localFunction(expression.expression)?.body : undefined;
    const [returned] = body === undefined ? [] : returnedExpressions(body);
    return returned === undefined ? null : columnsLiteral(returned);
  };

  const tableDefinition = (initializer: ts.Expression): TableDefinition | null => {
    if (!ts.isCallExpression(initializer) || calledName(initializer) !== 'pgTable') return null;
    const [name, columnsArgument] = initializer.arguments;
    const columns = columnsArgument === undefined ? null : columnsLiteral(columnsArgument);
    if (name === undefined || !ts.isStringLiteral(name) || columns === null) return null;
    const workspaceColumn = columns.properties.find(
      (property) => ts.isPropertyAssignment(property) && isWorkspaceColumn(property.initializer),
    );
    return {
      name: name.text,
      workspaceColumn: workspaceColumn?.name === undefined ? null : propertyName(workspaceColumn.name),
    };
  };

  const tablesOfType = (type: ts.TypeNode | undefined): TableDefinition[] => {
    if (type === undefined) return [];
    if (ts.isUnionTypeNode(type)) return type.types.flatMap(tablesOfType);
    if (ts.isTypeQueryNode(type)) {
      const table = symbolOf(type.exprName);
      const initializer = table === null ? null : constantInitializer(table);
      const definition = initializer === null ? null : tableDefinition(initializer);
      return definition === null ? [] : [definition];
    }
    if (!ts.isTypeReferenceNode(type)) return [];
    const declaration = symbolOf(type.typeName)?.declarations?.[0];
    return declaration !== undefined && ts.isTypeAliasDeclaration(declaration) ? tablesOfType(declaration.type) : [];
  };

  const sourceOf = (input: ts.Expression, bindings: Bindings): ts.Symbol | null => {
    const expression = unwrapped(input);
    const symbol = symbolOf(ts.isPropertyAccessExpression(expression) ? expression.name : expression);
    if (symbol === null) return null;
    const bound = bindings.get(symbol);
    if (bound !== undefined) return sourceOf(bound.expression, bound.bindings);
    const initializer = constantInitializer(symbol);
    return initializer !== null && ts.isIdentifier(initializer) ? sourceOf(initializer, bindings) : symbol;
  };

  const tableOf = (expression: ts.Expression, bindings: Bindings): TableReference | null => {
    const source = sourceOf(expression, bindings);
    if (source === null) return null;
    const initializer = constantInitializer(source);
    if (initializer === null) {
      const parameter = source.valueDeclaration;
      const definitions = parameter !== undefined && ts.isParameter(parameter) ? tablesOfType(parameter.type) : [];
      const [definition] = definitions;
      if (definition === undefined) return null;
      return {
        name: definitions.map(({ name }) => name).join('|'),
        source,
        workspaceColumn: definitions.find(({ workspaceColumn }) => workspaceColumn !== null)?.workspaceColumn ?? null,
      };
    }
    const aliased = calledName(initializer) === 'alias' && ts.isCallExpression(initializer) ? initializer.arguments[0] : undefined;
    const definition = aliased === undefined ? tableDefinition(initializer) : tableOf(aliased, bindings);
    return definition === null ? null : { ...definition, source };
  };

  const isDerivedSource = (input: ts.Expression): boolean => {
    const expression = unwrapped(input);
    if (ts.isTaggedTemplateExpression(expression) || calledName(expression) === 'as') return true;
    if (ts.isCallExpression(expression)) {
      const body = localFunction(expression.expression)?.body;
      const [returned] = body === undefined ? [] : returnedExpressions(body);
      return returned !== undefined && isDerivedSource(returned);
    }
    const symbol = ts.isIdentifier(expression) ? symbolOf(expression) : null;
    const initializer = symbol === null ? null : constantInitializer(symbol);
    return initializer !== null && isDerivedSource(initializer);
  };

  const workspaceColumnSource = (input: ts.Expression, bindings: Bindings): ts.Symbol | null => {
    const expression = unwrapped(input);
    if (!ts.isPropertyAccessExpression(expression)) return null;
    const table = tableOf(expression.expression, bindings);
    if (table === null) return null;
    const column = table.name === WORKSPACE_TABLE.name ? WORKSPACE_TABLE.column : table.workspaceColumn;
    return expression.name.text === column ? table.source : null;
  };

  const columnSource = (input: ts.Expression, bindings: Bindings): ts.Symbol | null => {
    const expression = unwrapped(input);
    if (ts.isPropertyAccessExpression(expression)) return sourceOf(expression.expression, bindings);
    const symbol = ts.isIdentifier(expression) ? symbolOf(expression) : null;
    const bound = symbol === null ? undefined : bindings.get(symbol);
    return bound === undefined ? null : columnSource(bound.expression, bound.bindings);
  };

  const comparison = (left: ts.Expression, right: ts.Expression, bindings: Bindings): WorkspaceCondition[] => {
    const source = workspaceColumnSource(left, bindings);
    return source === null ? [] : [{ comparedSource: columnSource(right, bindings), source }];
  };

  const parameterBindings = (called: LocalFunction, call: ts.CallExpression, bindings: Bindings): Bindings => {
    const bound = new Map(bindings);
    called.parameters.forEach((parameter, index) => {
      const symbol = symbolOf(parameter.name);
      const expression = parameter.dotDotDotToken === undefined
        ? call.arguments[index] ?? parameter.initializer
        : ts.factory.createArrayLiteralExpression(call.arguments.slice(index));
      if (symbol !== null && expression !== undefined) bound.set(symbol, { bindings, expression });
    });
    return bound;
  };

  type Evaluate = (expression: ts.Expression, bindings: Bindings, depth: number) => WorkspaceCondition[];

  const throughDefinition = (expression: ts.Expression, bindings: Bindings, depth: number, evaluate: Evaluate): WorkspaceCondition[] => {
    if (ts.isConditionalExpression(expression)) {
      return sharedByAll([expression.whenTrue, expression.whenFalse].map((branch) => evaluate(branch, bindings, depth)));
    }
    if (ts.isIdentifier(expression)) {
      const symbol = symbolOf(expression);
      if (symbol === null) return [];
      const bound = bindings.get(symbol);
      if (bound !== undefined) return evaluate(bound.expression, bound.bindings, depth);
      const initializer = constantInitializer(symbol);
      return initializer === null ? [] : evaluate(initializer, bindings, depth);
    }
    if (!ts.isCallExpression(expression)) return [];
    const called = localFunction(expression.expression);
    if (called?.body === undefined) return [];
    const inner = parameterBindings(called, expression, bindings);
    return sharedByAll(returnedExpressions(called.body).map(
      (returned) => returned === undefined ? [] : evaluate(returned, inner, depth),
    ));
  };

  const conditionsOfList: Evaluate = (input, bindings, depth) => {
    const expression = unwrapped(input);
    if (depth > MAX_RESOLUTION_DEPTH) return [];
    return ts.isArrayLiteralExpression(expression)
      ? conditionsOfAll(expression.elements, bindings, depth + 1)
      : throughDefinition(expression, bindings, depth + 1, conditionsOfList);
  };

  const conditionsOfAll = (elements: readonly ts.Expression[], bindings: Bindings, depth: number): WorkspaceCondition[] =>
    elements.flatMap((element) => ts.isSpreadElement(element)
      ? conditionsOfList(element.expression, bindings, depth)
      : conditionsOf(element, bindings, depth));

  const conditionsOf: Evaluate = (input, bindings, depth) => {
    const expression = unwrapped(input);
    if (depth > MAX_RESOLUTION_DEPTH) return [];
    if (!ts.isCallExpression(expression) || localFunction(expression.expression) !== null) {
      return throughDefinition(expression, bindings, depth + 1, conditionsOf);
    }
    const [left, right] = expression.arguments;
    switch (calledName(expression) ?? '') {
      case 'and':
        return conditionsOfAll(expression.arguments, bindings, depth + 1);
      case 'or':
        return expression.arguments.some(ts.isSpreadElement)
          ? []
          : sharedByAll(expression.arguments.map((branch) => conditionsOf(branch, bindings, depth + 1)));
      case 'eq':
        return left === undefined || right === undefined
          ? []
          : [...comparison(left, right, bindings), ...comparison(right, left, bindings)];
      case 'inArray':
        return left === undefined || right === undefined ? [] : comparison(left, right, bindings);
      default:
        return [];
    }
  };

  const joinConditions = (join: StatementChain['calls'][number], bindings: Bindings): WorkspaceCondition[] => {
    const [joined, on] = join.arguments;
    if (joined === undefined || on === undefined) return [];
    const conditions = conditionsOf(on, bindings, 0);
    if (join.name === 'innerJoin') return conditions;
    const source = sourceOf(joined, bindings);
    return join.name === 'leftJoin' ? conditions.filter((condition) => condition.source === source) : [];
  };

  const restrictsToWorkspace = (table: TableReference, calls: StatementChain['calls'], bindings: Bindings): boolean => {
    const where = calls.filter(({ name }) => name === 'where').at(-1)?.arguments[0];
    const joins = calls.filter(({ name }) => name === 'from' || name.endsWith('Join'));
    const conditions = [
      ...(where === undefined ? [] : conditionsOf(where, bindings, 0)),
      ...joins.flatMap((join) => joinConditions(join, bindings)),
    ];
    const statementSources = new Set([
      table.source,
      ...joins.flatMap(({ arguments: [joined] }) => joined === undefined ? [] : [sourceOf(joined, bindings)]),
    ]);
    const restricted = new Set<ts.Symbol>();
    let previousSize = -1;
    while (restricted.size !== previousSize) {
      previousSize = restricted.size;
      for (const { comparedSource, source } of conditions) {
        if (comparedSource === null || !statementSources.has(comparedSource) || restricted.has(comparedSource)) restricted.add(source);
      }
    }
    return restricted.has(table.source);
  };

  return { isDerivedSource, parameterBindings, restrictsToWorkspace, symbolOf, tableDefinition, tableOf };
};

const STATEMENT_KINDS: Readonly<Record<string, StatementKind>> = {
  $count: 'select',
  delete: 'delete',
  from: 'select',
  update: 'update',
};

const statementKind = (call: ts.CallExpression): StatementKind | null => {
  if (!ts.isPropertyAccessExpression(call.expression)) return null;
  const method = call.expression.name.text;
  if (method === 'from' && !startsWithSelect(call.expression.expression)) return null;
  return Object.hasOwn(STATEMENT_KINDS, method) ? STATEMENT_KINDS[method] ?? null : null;
};

const declaredName = (node: ts.Node): string | null => {
  if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) {
    return propertyName(node.name);
  }
  return null;
};

const enclosingFunctionPath = (node: ts.Node): string => {
  const names: string[] = [];
  for (let current = node; !ts.isSourceFile(current); current = current.parent) {
    const parent = current.parent;
    const named = ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current)
      ? current
      : implementedFunction(current) ? parent : null;
    const name = named === null ? null : declaredName(named);
    if (name !== null) names.unshift(name);
  }
  return names.length === 0 ? '<module>' : names.join('.');
};

const enclosingLocalFunction = (node: ts.Node): { called: LocalFunction; name: ts.Identifier } | null => {
  let current = node.parent;
  while (!ts.isSourceFile(current)) {
    if (ts.isFunctionDeclaration(current) && current.name !== undefined) return { called: current, name: current.name };
    if (isLocalFunction(current) && ts.isVariableDeclaration(current.parent) && ts.isIdentifier(current.parent.name)) {
      return { called: current, name: current.parent.name };
    }
    if (implementedFunction(current)) return null;
    current = current.parent;
  }
  return null;
};

const isReturnedBy = (expression: ts.Expression, called: LocalFunction): boolean =>
  called.body !== undefined && returnedExpressions(called.body).includes(expression);

const isRuntimeUse = (name: ts.Identifier): boolean =>
  !ts.isTypeQueryNode(name.parent)
  && !ts.isImportSpecifier(name.parent)
  && !ts.isExportSpecifier(name.parent)
  && !(ts.isVariableDeclaration(name.parent) && name.parent.name === name)
  && !(ts.isFunctionDeclaration(name.parent) && name.parent.name === name);

const isBuilderStatement = (kind: StatementKind, chain: StatementChain): boolean =>
  kind === 'select' || chain.calls.some(({ name }) => name === 'set' || name === 'where' || name === 'returning');

const uniqueSubjects = (statements: readonly WorkspaceStatement[]): WorkspaceStatement[] => {
  const seen = new Map<string, number>();
  return statements.map((statement) => {
    const occurrence = (seen.get(statement.subject) ?? 0) + 1;
    seen.set(statement.subject, occurrence);
    return occurrence === 1 ? statement : { ...statement, subject: `${statement.subject} (${String(occurrence)})` };
  });
};

export const auditWorkspaceStatements = (
  sources: readonly TenantScopeSource[],
  exceptions: Readonly<Record<string, string>> = WORKSPACE_STATEMENT_EXCEPTIONS,
  reportAllStale = true,
): WorkspaceStatementAudit => {
  const audited = sources.filter(({ file, source }) =>
    (file.startsWith('adapters/') || source.includes('#adapters/db/')) && !file.endsWith('.fixture.ts'));
  const program = programOf(audited);
  const resolver = createStatementResolver(program.getTypeChecker());
  const uses = new Map<ts.Symbol, ts.Identifier[]>();
  const statementCalls: Array<{ call: ts.CallExpression; kind: StatementKind; target: ts.Expression }> = [];
  const workspaceTables = new Set<string>();

  for (const { file } of audited) {
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && isRuntimeUse(node)) {
        const symbol = resolver.symbolOf(node);
        const known = symbol === null ? undefined : uses.get(symbol);
        if (known !== undefined) known.push(node);
        else if (symbol !== null) uses.set(symbol, [node]);
      }
      if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
        const definition = resolver.tableDefinition(node.initializer);
        if (definition !== null && definition.workspaceColumn !== null) workspaceTables.add(definition.name);
      }
      if (ts.isCallExpression(node)) {
        const kind = statementKind(node);
        const target = node.arguments[0];
        if (kind !== null && target !== undefined) statementCalls.push({ call: node, kind, target });
      }
      ts.forEachChild(node, visit);
    };
    const sourceFile = program.getSourceFile(virtualPath(file));
    if (sourceFile !== undefined) visit(sourceFile);
  }

  const described = (node: ts.Expression, kind: StatementKind, table: string): WorkspaceStatement => {
    const sourceFile = node.getSourceFile();
    const file = sourceFile.fileName.slice(1);
    const start = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node;
    return {
      file,
      kind,
      line: sourceFile.getLineAndCharacterOfPosition(start.getStart(sourceFile)).line + 1,
      subject: `${file}#${enclosingFunctionPath(node)}:${kind} ${table}`,
      table,
    };
  };

  const unrestrictedPlaces = (call: ts.CallExpression, table: TableReference): ts.Expression[] => {
    const chain = statementChain(call);
    const counted = ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === '$count';
    const calls = [{ arguments: counted ? call.arguments.slice(1) : call.arguments, name: counted ? 'where' : 'from' }, ...chain.calls];
    if (resolver.restrictsToWorkspace(table, calls, NO_BINDINGS)) return [];
    const helper = enclosingLocalFunction(call);
    const symbol = helper === null ? null : resolver.symbolOf(helper.name);
    if (helper === null || symbol === null) return [call];
    const places = uses.get(symbol) ?? [];
    const unrestricted = places.filter((place) => {
      const site = place.parent;
      if (!ts.isCallExpression(site) || site.expression !== place) return true;
      const continued = isReturnedBy(chain.end, helper.called) ? statementChain(site).calls : [];
      return !resolver.restrictsToWorkspace(table, [...calls, ...continued], resolver.parameterBindings(helper.called, site, NO_BINDINGS));
    });
    return unrestricted.length === places.length ? [call] : unrestricted;
  };

  const scoped: WorkspaceStatement[] = [];
  const unresolved: WorkspaceStatement[] = [];
  for (const { call, kind, target } of statementCalls) {
    const table = resolver.tableOf(target, NO_BINDINGS);
    if (table === null) {
      if (isBuilderStatement(kind, statementChain(call)) && !resolver.isDerivedSource(target)) {
        unresolved.push(described(call, kind, target.getText()));
      }
      continue;
    }
    if (table.workspaceColumn === null) continue;
    const places = unrestrictedPlaces(call, table);
    if (places.length === 0) scoped.push(described(call, kind, table.name));
    unresolved.push(...places.map((place) => described(place, kind, table.name)));
  }

  const undecided = uniqueSubjects(unresolved);
  const found = new Set(undecided.map(({ subject }) => subject));
  const files = new Set(audited.map(({ file }) => file));
  return {
    exceptions: undecided.filter(({ subject }) => hasReason(exceptions, subject)),
    scoped,
    staleExceptions: Object.keys(exceptions).filter(
      (subject) => !found.has(subject) && (reportAllStale || files.has(subject.split('#')[0] ?? '')),
    ),
    violations: undecided.filter(({ subject }) => !hasReason(exceptions, subject)),
    workspaceTables: [...workspaceTables].sort(),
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
  const sources = collectTenantScopeSources(requestedPaths.length > 0 ? requestedPaths : undefined);
  const statements = auditWorkspaceStatements(sources, WORKSPACE_STATEMENT_EXCEPTIONS, requestedPaths.length === 0);
  const audit = auditTenantRepositoryScopes(
    sources,
    TENANT_SCOPE_EXCEPTIONS,
    NON_DATA_PORTS,
    requestedPaths.length === 0,
  );
  if (
    audit.violations.length > 0
    || audit.ignoredTenantParameters.length > 0
    || audit.staleExceptions.length > 0
    || audit.staleExcludedPorts.length > 0
    || statements.violations.length > 0
    || statements.staleExceptions.length > 0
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
      process.stderr.write(`  stale exception or exception without a reason: ${exception}\n`);
    }
    for (const port of audit.staleExcludedPorts) {
      process.stderr.write(`  stale non-data port or port without a reason: ${port}\n`);
    }
    for (const statement of statements.violations) {
      process.stderr.write(
        `  ${statement.file}:${String(statement.line)} ${statement.kind} on ${statement.table} has no workspace condition this check can see and no exception with a reason (${statement.subject})\n`,
      );
    }
    for (const exception of statements.staleExceptions) {
      process.stderr.write(`  stale statement exception: ${exception}\n`);
    }
    process.exit(1);
  }
  process.stdout.write(
    `tenant-scope-check: OK — ${String(audit.methods.length)} method(s), ${String(audit.exceptions.length)} justified platform exception(s), ${String(audit.excludedPorts.length)} non-data port(s), ${String(statements.scoped.length)} workspace statement(s), ${String(statements.exceptions.length)} justified statement exception(s)\n`,
  );
}
