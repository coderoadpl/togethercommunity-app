import { appError, err, integrationAuth, integrationNotConfigured, integrationUnavailable, mapShipmentTrackingStatus, notFound, ok, orderShipmentAllowed, orderShippingSchema, shipmentTrackingConfirmsDispatch, validation, type AppError, type OrderListItem, type Result } from '#core/domain/index.js';
import { buildFurgonetkaPackage, furgonetkaBuyInputSchema, furgonetkaConsentInputSchema, furgonetkaOrderInputSchema, furgonetkaPackageWithinStageWindow, furgonetkaRefreshInputSchema, type FurgonetkaConsentIntent, type FurgonetkaPackagePayload, type FurgonetkaRegulation, type FurgonetkaShipmentView } from '#core/domain/furgonetka-fulfilment.js';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { FurgonetkaAccount, FurgonetkaFailure, FurgonetkaFulfilmentProvider, FurgonetkaLabelFile, FurgonetkaPackage } from '../furgonetka-ports.js';
import type { FurgonetkaTrackingJob, FurgonetkaTrackingRepository } from '../furgonetka-tracking-ports.js';
import type { ShipmentTrackingRepository } from '../shipment-tracking-ports.js';
import type { IdGenerator, TenantRepository } from '../ports.js';
import type { FurgonetkaClaim, FurgonetkaShipmentRecord, FurgonetkaShipmentRepository } from '../furgonetka-shipment-ports.js';
import { confirmFurgonetkaQuote, furgonetkaQuoteError, furgonetkaSlotFor, priceFurgonetkaPackage, type FurgonetkaQuoteDeps } from './furgonetka-fulfilment.js';
import { verifyFurgonetkaOwner, verifyInheritedFurgonetkaOrganizationAccess, type FurgonetkaBrowser } from '../furgonetka-browser.js';
import { readEffectiveFurgonetkaSlot, withFurgonetkaReadAccount } from './furgonetka-settings.js';
import { shipOrder, shipOrderFromCarrier, type ShipOrderDeps } from './order-fulfilment.js';

export type FurgonetkaPurchaseDeps = Omit<FurgonetkaQuoteDeps, 'provider'> & {
  provider: FurgonetkaFulfilmentProvider; shipments: FurgonetkaShipmentRepository; ship: ShipOrderDeps;
  tenants: Pick<TenantRepository, 'findById'>;
  tracking?: Pick<ShipmentTrackingRepository, 'record' | 'listInStoredOrder'>;
  ids: IdGenerator;
};

const conflict = (message = 'The Furgonetka shipment or order changed. Refresh and try again.') => appError('conflict', message);
const providerError = (reason: FurgonetkaFailure) => reason === 'unauthorized'
  ? integrationAuth('Reconnect Furgonetka in Studio.') : integrationUnavailable('Furgonetka did not confirm the operation. Refresh before taking further action.');
const invalid = () => err(validation('Invalid Furgonetka shipment request'));
const view = (row: FurgonetkaShipmentRecord | null, state?: FurgonetkaShipmentView['state']): FurgonetkaShipmentView => ({
  state: state ?? (row === null ? 'none' : row.boughtAt !== null ? 'bought' : row.charge?.failed === true ? 'charge_failed' : row.charge !== null ? 'charge_pending'
    : row.packageId !== null ? 'staged' : row.stage !== null ? 'reconciliation_required' : 'staging'),
  ...row?.tracking,
  packageId: row?.packageId ?? null, format: row?.stage?.format ?? null, trackingNumber: row?.trackingNumber ?? null,
});

const findOrder = async (tenantId: string, orderId: string, deps: FurgonetkaPurchaseDeps) => {
  const order = await deps.orderDetails.findById(tenantId, orderId);
  if (order === null) return err(notFound('Order was not found'));
  const shipping = orderShippingSchema.safeParse(order.shipping);
  if (!shipping.success || shipping.data.carrier !== 'furgonetka' || shipping.data.furgonetka === undefined) {
    return err(validation('This order does not use a Furgonetka delivery option', { field: 'shipping' }));
  }
  return ok({ order, shipping: shipping.data, slot: furgonetkaSlotFor(order), service: shipping.data.furgonetka });
};
type OrderTarget = Extract<Awaited<ReturnType<typeof findOrder>>, { ok: true }>['value'];
const claimFor = (ctx: Ctx | null, orderId: string, deps: FurgonetkaPurchaseDeps): FurgonetkaClaim => ({
  orderId, token: deps.ids.nextId(), now: deps.clock.nowIso(), actorUserId: ctx !== null && ctx.machineActor === undefined ? ctx.identity.userId : null,
});

const useClaim = async <T>(ctx: Ctx | null, tenantId: string, target: OrderTarget, deps: FurgonetkaPurchaseDeps,
  run: (row: FurgonetkaShipmentRecord, current: () => FurgonetkaClaim, started: FurgonetkaClaim) => Promise<Result<T, AppError>>, trackingOnly = false): Promise<Result<T, AppError>> => {
  const claim = claimFor(ctx, target.order.id, deps);
  const shipping = JSON.stringify(target.shipping);
  const acquired = await deps.shipments.acquire(tenantId, {
    ...claim, id: deps.ids.nextId(), slot: target.slot, companyId: target.service.companyId, trackingOnly,
    matchesOrder: (locked) => JSON.stringify(locked.shipping) === shipping,
  });
  if (acquired.kind !== 'acquired') return err(conflict(acquired.kind === 'lease_held' ? 'A Furgonetka operation is still in progress.' : undefined));
  const current = () => ({ ...claim, now: deps.clock.nowIso() });
  try {
    return await run(acquired.shipment, current, claim);
  } finally {
    await deps.shipments.finish(tenantId, current());
  }
};

const packageMatches = (row: FurgonetkaShipmentRecord, pkg: FurgonetkaPackage) => row.stage !== null
  && (row.packageId === null || row.packageId === pkg.id) && row.stage.reference === pkg.reference && row.stage.serviceId === pkg.serviceId;

const partyKey = (party: FurgonetkaPackagePayload['receiver']) => [party.name, party.company, party.email, party.phone,
  party.country_code, party.point, party.street, party.postcode, party.city];
const draftKey = (payload: FurgonetkaPackagePayload) => {
  const [parcel] = payload.parcels;
  return JSON.stringify([payload.service_id, partyKey(payload.pickup), partyKey(payload.receiver),
    [parcel.type, parcel.quantity, parcel.height, parcel.width, parcel.depth, parcel.weight, parcel.description],
    payload.additional_services?.digital_label === true]);
};

const termsView = (row: FurgonetkaShipmentRecord, tenantId: string, regulations: FurgonetkaRegulation[], deps: FurgonetkaPurchaseDeps) => ({
  ...view(row, 'regulations_required'), regulations,
  consent: deps.signer.fingerprint(JSON.stringify(['regulations', tenantId, row.orderId, row.slot, row.companyId, row.packageId, regulations])),
});

const mayCharge = (row: FurgonetkaShipmentRecord) => row.charge === null || row.charge.failed === true;
const canceled = () => conflict('The Furgonetka shipment was canceled.');

const reconcileConsent = async (
  tenantId: string,
  account: FurgonetkaAccount & { generation: string; source: 'workspace' | 'organization'; organizationId: string | null },
  row: FurgonetkaShipmentRecord,
  current: () => FurgonetkaClaim,
  deps: FurgonetkaPurchaseDeps,
): Promise<Result<boolean, AppError>> => {
  const intent = row.consent;
  if (intent === null) return ok(true);
  if (intent.generation !== account.generation) return err(conflict('The Furgonetka account changed while carrier consent was pending.'));
  const accepted = await deps.provider.regulationsAccepted(account, row.slot, intent.terms);
  if (!accepted.ok) return err(providerError(accepted.error));
  if (!accepted.value) return ok(false);
  const expectedSource = account.source === 'organization'
    ? (account.organizationId === null ? null : { source: 'organization' as const, organizationId: account.organizationId })
    : { source: 'workspace' as const };
  if (expectedSource === null) return err(conflict());
  return await deps.shipments.confirmConsent(tenantId, current(), intent, 'readback', expectedSource) ? ok(true) : err(conflict());
};

const saveTracking = async (tenantId: string, row: FurgonetkaShipmentRecord, pkg: FurgonetkaPackage | null, current: () => FurgonetkaClaim, deps: FurgonetkaPurchaseDeps) => {
  if (row.trackingNumber !== null || pkg?.trackingNumber == null || !packageMatches(row, pkg) || pkg.state !== 'ordered') return ok(view(row));
  if (!await deps.shipments.recordTracking(tenantId, current(), pkg.trackingNumber)) return err(conflict());
  return ok(view({ ...row, trackingNumber: pkg.trackingNumber }));
};

const refreshTracking = async (tenantId: string, account: FurgonetkaAccount & { generation: string }, row: FurgonetkaShipmentRecord,
  current: () => FurgonetkaClaim, deps: FurgonetkaPurchaseDeps, bestEffort: boolean, pkg?: FurgonetkaPackage | null, staffShips = false) => {
  if (row.packageId === null || row.boughtAt === null) return ok(view(row));
  const saved = await saveTracking(tenantId, row, pkg ?? null, current, deps);
  if (!saved.ok) return saved;
  const result = await deps.provider.tracking(account, row.slot, row.packageId, saved.value.trackingNumber);
  if (!result.ok) return bestEffort ? saved : err(providerError(result.error));
  const observation = result.value;
  if (observation === null || Date.parse(observation.trackingObservedAt) > Date.parse(current().now) + 300_000) return saved;
  const normalized = mapShipmentTrackingStatus('furgonetka', observation.trackingState);
  const isNewObservation = row.tracking === null || Date.parse(observation.trackingObservedAt) > Date.parse(row.tracking.trackingObservedAt);
  const providerEventId = JSON.stringify(['furgonetka', row.companyId, row.packageId, observation.trackingState, observation.trackingObservedAt]);
  const trackingNumber = saved.value.trackingNumber;
  await deps.tracking?.record({
    tenantId, orderId: row.orderId, environment: row.slot, provider: 'furgonetka', providerShipmentId: row.packageId,
    providerEventId, source: current().actorUserId === null ? 'poll' : 'manual_refresh', trackingNumber,
    rawStatus: observation.trackingState, status: normalized, occurredAt: observation.trackingObservedAt,
    receivedAt: current().now, details: {},
  });
  if (isNewObservation) {
    if (!await deps.shipments.recordTrackingStatus(tenantId, current(), observation, account.generation)) return err(conflict());
  } else if (row.tracking?.trackingObservedAt !== observation.trackingObservedAt || row.tracking.trackingState !== observation.trackingState) {
    return saved;
  }
  const leftToStaff = staffShips && normalized === 'delivered';
  if (!leftToStaff && shipmentTrackingConfirmsDispatch(normalized) && trackingNumber !== null) {
    const shipped = await shipOrderFromCarrier(tenantId, {
      orderId: row.orderId, carrier: 'furgonetka', trackingNumber, trackingEventId: providerEventId, providerShipmentId: row.packageId,
    }, { ...deps.ship, tenantLookup: deps.tenants, tracking: deps.tracking });
    if (!shipped.ok && shipped.error.code !== 'fulfilment_conflict' && shipped.error.code !== 'validation') return shipped;
  }
  return ok(isNewObservation ? { ...saved.value, ...observation } : saved.value);
};

const chargeResult = async (tenantId: string, account: FurgonetkaAccount & { generation: string }, row: FurgonetkaShipmentRecord, current: () => FurgonetkaClaim, deps: FurgonetkaPurchaseDeps, options: { poll?: boolean; bestEffortTracking: boolean; dispatch: boolean | undefined }) => {
  if (row.packageId === null || row.charge === null) return err(conflict());
  if (row.charge.failed === true) return ok(view(row));
  const { packageId, slot, charge } = row;
  const { poll, bestEffortTracking, dispatch } = options;
  const deadline = performance.now() + (poll ? 5_000 : 2_000);
  let status: 'pending' | 'bought' | 'failed' | 'unknown' = row.boughtAt === null ? 'unknown' : 'bought';
  if (row.boughtAt === null) {
    for (let attempt = 0; attempt < (poll ? 4 : 1); attempt++) {
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) break;
      const read = await deps.provider.orderResult(account, slot, charge.uuid, packageId, Math.min(2_000, remaining));
      status = read.ok ? read.value : 'unknown';
      if (status !== 'pending' || !poll || deadline - performance.now() < 250) break;
      await deps.settings.wait(250);
    }
    if (status === 'pending') return ok(view(row));
  }
  const found = row.trackingNumber === null || row.boughtAt === null || dispatch === true ? await deps.provider.packageDetails(account, slot, packageId) : null;
  const pkg = found?.ok === true && packageMatches(row, found.value) ? found.value : null;
  if (row.boughtAt === null && status !== 'bought' && pkg?.state !== 'ordered') {
    if (status !== 'failed' || pkg?.state !== 'waiting') return ok(view(row));
    if (!await deps.shipments.failCharge(tenantId, current(), charge.uuid)) return err(conflict());
    return ok(view({ ...row, charge: { ...charge, failed: true } }));
  }
  const confirmed = current();
  if (row.boughtAt === null && !await deps.shipments.confirmBought(tenantId, confirmed)) return err(conflict());
  if (dispatch) {
    if (row.tracking?.trackingState === 'canceled' || pkg?.state === 'cancelled') return err(canceled());
    if (pkg?.state !== 'ordered') return err(conflict('Furgonetka did not confirm an active shipment.'));
  }
  return refreshTracking(tenantId, account, { ...row, boughtAt: row.boughtAt ?? confirmed.now }, current, deps, bestEffortTracking, pkg, dispatch === true);
};

const confirmDispatch = async (ctx: Ctx, order: OrderListItem, result: Result<FurgonetkaShipmentView, AppError>, markShipped: boolean | undefined, deps: FurgonetkaPurchaseDeps) => {
  if (!result.ok || !markShipped || result.value.state !== 'bought') return result;
  if (result.value.trackingState === 'canceled') return err(canceled());
  if (result.value.trackingNumber === null) return result;
  const trackingNumber = result.value.trackingNumber;
  const sameDispatch = (candidate: OrderListItem | null) => candidate?.shipment?.carrier === 'furgonetka' && candidate.shipment.trackingNumber === trackingNumber;
  if (order.fulfilmentStatus === 'shipped') return sameDispatch(order) ? result : err(conflict('This order was already dispatched with different tracking details.'));
  const shipped = await shipOrder(ctx, { orderId: order.id, carrier: 'furgonetka', trackingNumber }, deps.ship);
  if (!shipped.ok) {
    if (shipped.error.code !== 'fulfilment_conflict' || !sameDispatch(await deps.orderDetails.findById(order.tenantId, order.id))) return shipped;
  }
  return result;
};

export const getFurgonetkaShipment = async (ctx: Ctx, input: unknown, deps: FurgonetkaPurchaseDeps) => {
  const tenant = authorizeTenant(ctx, 'order:read');
  if (!tenant.ok) return tenant;
  const parsed = furgonetkaOrderInputSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const target = await findOrder(tenant.value, parsed.data.orderId, deps);
  return target.ok ? ok(view(await deps.shipments.findByOrder(tenant.value, target.value.order.id))) : target;
};

export const buyFurgonetkaShipment = async (ctx: Ctx, input: unknown, deps: FurgonetkaPurchaseDeps) => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = furgonetkaBuyInputSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const target = await findOrder(tenant.value, parsed.data.orderId, deps);
  if (!target.ok) return target;
  const { order, slot, service } = target.value;
  const { confirmation, markShipped, ...quoteInput } = parsed.data;
  return useClaim<FurgonetkaShipmentView>(ctx, tenant.value, target.value, deps, async (initial, current) => {
    const result = await withFurgonetkaReadAccount<FurgonetkaShipmentView>(tenant.value, slot, service.companyId, deps.settings, async (account, defaults) => {
      if (!mayCharge(initial)) return ok(await chargeResult(tenant.value, account, initial, current, deps, { bestEffortTracking: !markShipped, dispatch: markShipped }));
      const allowed = orderShipmentAllowed(order);
      if (!allowed.ok) return ok(allowed);
      if (defaults === null) return ok(err(integrationNotConfigured('Configure the Furgonetka sender and parcel defaults in Studio.')));
      const built = buildFurgonetkaPackage(order, defaults, quoteInput);
      if (!built.ok) return ok(built);
      const { payload, format } = built.value;
      const fingerprint = deps.signer.fingerprint(JSON.stringify(payload));
      if (initial.stage !== null && (initial.stage.fingerprint !== fingerprint || initial.stage.format !== format)) {
        return ok(err(conflict('A Furgonetka draft already exists with different shipment details. Restore those details or reconcile in Furgonetka.')));
      }
      const price = await priceFurgonetkaPackage(slot, account, built.value, deps.provider);
      if (!price.ok) return ok(err(furgonetkaQuoteError(price.error)));
      if (!price.value.ok) return ok(price.value);
      const grossCents = price.value.value;
      const binding = { tenantId: tenant.value, orderId: order.id, slot, companyId: service.companyId, serviceId: service.serviceId, fingerprint, format,
        ...(initial.charge?.failed === true ? { failedChargeUuid: initial.charge.uuid } : {}) };
      const confirm = () => confirmFurgonetkaQuote(confirmation, binding, grossCents, Date.parse(deps.clock.nowIso()), deps.signer);
      const confirmed = confirm();
      if (!confirmed.ok) return ok(confirmed);
      const connectionUnchanged = async () => {
        const latest = await readEffectiveFurgonetkaSlot(tenant.value, slot, deps.settings);
        if (latest.source !== account.source) return false;
        if (latest.source === 'organization' && (latest.organizationStatus !== 'active' || latest.organizationId !== account.organizationId)) return false;
        return latest.connection?.generation === account.generation && JSON.stringify(latest.connection.defaults) === JSON.stringify(defaults);
      };
      let row = initial;
      if (row.stage === null) {
        if (!await connectionUnchanged()) return ok(err(conflict()));
        const started = current();
        const stage = { reference: deps.settings.randomState().slice(0, 22), serviceId: service.serviceId, fingerprint, format };
        if (!await deps.shipments.beginStage(tenant.value, started, stage)) return ok(err(conflict()));
        row = { ...row, stage, stageAttemptedAt: started.now };
        const created = await deps.provider.stage(account, slot, payload, stage.reference);
        if (!created.ok || !packageMatches(row, created.value)) return ok(ok(view(row)));
        if (!await deps.shipments.recordPackage(tenant.value, current(), created.value.id, false)) return ok(err(conflict()));
        row = { ...row, packageId: created.value.id };
      } else if (row.packageId === null) {
        const recovered = await recover(tenant.value, account, row, current, deps);
        if (!recovered.ok) return ok(recovered);
        if (recovered.value === null) return ok(ok(view(row)));
        row = { ...row, packageId: recovered.value.id };
      }
      if (row.packageId === null) return ok(err(conflict()));
      const reconciled = await reconcileConsent(tenant.value, account, row, current, deps);
      if (!reconciled.ok) return ok(reconciled);
      const terms = await deps.provider.regulations(account, slot, row.packageId);
      const details = await deps.provider.packageDetails(account, slot, row.packageId);
      if (!details.ok) return ok(err(providerError(details.error)));
      const pkg = details.value;
      if (!packageMatches(row, pkg)) return ok(err(conflict()));
      if (pkg.state !== 'waiting') return ok(ok(view(row, 'reconciliation_required')));
      if (!terms.ok) return ok(err(providerError(terms.error)));
      if (terms.value.length !== 0) return ok(ok(termsView(row, tenant.value, terms.value, deps)));
      if (!reconciled.value) return ok(ok(view(row, 'reconciliation_required')));
      if (pkg.draft === null || draftKey(pkg.draft) !== draftKey(payload)) {
        return ok(err(conflict('The Furgonetka draft does not match the confirmed shipment details. Reconcile the draft before buying.')));
      }
      if (pkg.grossCents !== null && pkg.grossCents !== grossCents) return ok(err(conflict('The staged package price differs from the confirmed quote. Verify the draft price in Furgonetka.')));
      const reconfirmed = confirm();
      if (!reconfirmed.ok) return ok(reconfirmed);
      if (!await connectionUnchanged()) return ok(err(conflict()));
      const charge = { uuid: deps.ids.nextId(), grossCents };
      if (!await deps.shipments.beginCharge(tenant.value, current(), charge)) return ok(err(conflict()));
      const submitted = await deps.provider.order(account, slot, charge.uuid, pkg.id, format);
      if (!submitted.ok && submitted.error === 'terms_required') {
        if (!await deps.shipments.releaseRejectedCharge(tenant.value, current(), charge.uuid, row.charge)) return ok(err(conflict()));
        const replacement = await deps.provider.regulations(account, slot, pkg.id);
        if (!replacement.ok) return replacement;
        return ok(ok(replacement.value.length === 0 ? view(row) : termsView(row, tenant.value, replacement.value, deps)));
      }
      return ok(await chargeResult(tenant.value, account, { ...row, charge }, current, deps, { poll: true, bestEffortTracking: !markShipped, dispatch: markShipped }));
    }, providerError, false);
    return confirmDispatch(ctx, order, result, markShipped, deps);
  });
};

const recover = async (tenantId: string, account: FurgonetkaAccount, row: FurgonetkaShipmentRecord, current: () => FurgonetkaClaim, deps: FurgonetkaPurchaseDeps, knownId?: string) => {
  if (row.stage === null || row.stageAttemptedAt === null) return ok(null);
  const pkg = knownId === undefined ? await deps.provider.recoverPackage(account, row.slot, row.stage, row.stageAttemptedAt)
    : await deps.provider.packageDetails(account, row.slot, knownId);
  if (!pkg.ok) return err(providerError(pkg.error));
  if (pkg.value === null || !packageMatches(row, pkg.value) || !furgonetkaPackageWithinStageWindow(pkg.value.addedAt, row.stageAttemptedAt)
    || (knownId !== undefined && pkg.value.id !== knownId)) {
    return knownId === undefined ? ok(null) : err(conflict('That Furgonetka package does not match the saved draft attempt.'));
  }
  return await deps.shipments.recordPackage(tenantId, current(), pkg.value.id, true) ? ok(pkg.value) : err(conflict());
};

export const refreshFurgonetkaShipment = async (ctx: Ctx, input: unknown, deps: FurgonetkaPurchaseDeps) => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = furgonetkaRefreshInputSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const target = await findOrder(tenant.value, parsed.data.orderId, deps);
  if (!target.ok) return target;
  const { order, slot, service } = target.value;
  const existing = await deps.shipments.findByOrder(tenant.value, order.id);
  const { markShipped, reconcilePackageId } = parsed.data;
  if (existing?.stage == null) return reconcilePackageId === undefined ? ok(view(existing)) : err(conflict());
  return useClaim<FurgonetkaShipmentView>(ctx, tenant.value, target.value, deps, async (row, current) => {
    const result = await withFurgonetkaReadAccount<FurgonetkaShipmentView>(tenant.value, slot, service.companyId, deps.settings, async (account) => {
      if (reconcilePackageId !== undefined && (row.packageId !== null || row.stageAttemptedAt === null)) return ok(err(conflict()));
      if (!mayCharge(row)) return ok(await chargeResult(tenant.value, account, row, current, deps, { bestEffortTracking: false, dispatch: markShipped }));
      const adopted = row.packageId === null ? await recover(tenant.value, account, row, current, deps, reconcilePackageId) : ok(null);
      if (!adopted.ok) return ok(adopted);
      const packageId = row.packageId ?? adopted.value?.id ?? null;
      if (packageId === null) return ok(ok(view(row)));
      if (reconcilePackageId !== undefined) return ok(ok(view({ ...row, packageId }, adopted.value?.state === 'waiting' ? 'staged' : 'reconciliation_required')));
      const reconciled = await reconcileConsent(tenant.value, account, row, current, deps);
      if (!reconciled.ok) return ok(reconciled);
      const terms = await deps.provider.regulations(account, slot, packageId);
      if (!terms.ok) return terms;
      const stage = { ...row, packageId };
      return ok(ok(terms.value.length === 0 ? view(stage, reconciled.value ? undefined : 'reconciliation_required') : termsView(stage, tenant.value, terms.value, deps)));
    }, providerError, false);
    return confirmDispatch(ctx, order, result, markShipped, deps);
  });
};

export const refreshQueuedFurgonetkaShipment = async (job: FurgonetkaTrackingJob, deps: FurgonetkaPurchaseDeps, queue: FurgonetkaTrackingRepository): Promise<void> => {
  const { tenantId, orderId, binding, source, organizationId } = job;
  const target = await findOrder(tenantId, orderId, deps);
  if (!target.ok || target.value.slot !== binding.slot || target.value.service.companyId !== binding.companyId) return;
  await useClaim(null, tenantId, target.value, deps, async (row, current, started) => {
    const result = await withFurgonetkaReadAccount(tenantId, row.slot, row.companyId, deps.settings, async (account) => {
      if (account.source !== source || account.organizationId !== organizationId
        || account.generation !== binding.generation || row.boughtAt === null || row.packageId === null) return ok(err(conflict()));
      const pkg = row.trackingNumber === null ? await deps.provider.packageDetails(account, row.slot, row.packageId) : null;
      return ok(await refreshTracking(tenantId, account, row, current, deps, false, pkg?.ok === true ? pkg.value : null));
    }, providerError, false);
    const retryAt = result.ok ? null : new Date(Date.parse(current().now) + 300_000).toISOString();
    await queue.settle(tenantId, job, started.token, started.now, retryAt);
    return result;
  }, true);
};

export const acceptFurgonetkaRegulations = async (ctx: Ctx, input: unknown, browser: FurgonetkaBrowser, deps: FurgonetkaPurchaseDeps) => {
  const owner = await verifyFurgonetkaOwner(ctx, browser, deps.settings, authorizeTenant(ctx, 'tenant:secret:write'));
  if (!owner.ok) return owner;
  const parsed = furgonetkaConsentInputSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const { tenantId } = owner.value;
  const orgAccess = await verifyInheritedFurgonetkaOrganizationAccess(ctx, tenantId, deps.settings);
  if (!orgAccess.ok) return orgAccess;
  const authorizedSource = orgAccess.value.source === 'organization'
    ? { source: 'organization' as const, organizationId: orgAccess.value.organizationId }
    : { source: 'workspace' as const };
  const target = await findOrder(tenantId, parsed.data.orderId, deps);
  if (!target.ok) return target;
  const existing = await deps.shipments.findByOrder(tenantId, target.value.order.id);
  if (existing?.packageId == null || !mayCharge(existing)) return err(conflict());
  const { slot, service } = target.value;
  return useClaim<FurgonetkaShipmentView>(ctx, tenantId, target.value, deps, (row, current) =>
    withFurgonetkaReadAccount(tenantId, slot, service.companyId, deps.settings, async (account) => {
      if (account.source !== authorizedSource.source
        || (authorizedSource.source === 'organization' && account.organizationId !== authorizedSource.organizationId)) {
        return ok(err(conflict()));
      }
      if (row.packageId === null || !mayCharge(row)) return ok(err(conflict()));
      if (row.consent !== null) {
        const reconciled = await reconcileConsent(tenantId, account, row, current, deps);
        if (!reconciled.ok) return ok(reconciled);
        if (reconciled.value) return ok(ok(view(row)));
      }
      const terms = await deps.provider.regulations(account, slot, row.packageId);
      if (!terms.ok) return terms;
      if (terms.value.length === 0) return ok(ok(view(row, row.consent === null ? undefined : 'reconciliation_required')));
      const displayed = termsView(row, tenantId, terms.value, deps);
      if (parsed.data.consent !== displayed.consent) return ok(err(conflict('Furgonetka regulations changed. Review the current version before accepting.')));
      const latest = await readEffectiveFurgonetkaSlot(tenantId, slot, deps.settings);
      if (latest.source !== authorizedSource.source
        || (authorizedSource.source === 'organization'
          && (latest.source !== 'organization' || latest.organizationStatus !== 'active' || latest.organizationId !== authorizedSource.organizationId))
        || latest.connection?.generation !== account.generation) return ok(err(conflict()));
      if (terms.value.some(({ datetime }) => datetime === null)) return ok(err(conflict('Furgonetka did not provide a regulation effective date.')));
      const claim = current();
      if (claim.actorUserId === null) return ok(err(conflict()));
      const versions = terms.value.map(({ service: carrier, version }) => ({ service: carrier, version }));
      const intent: FurgonetkaConsentIntent = row.consent ?? { actorUserId: claim.actorUserId, generation: account.generation,
        requestedAt: claim.now, token: claim.token, terms: versions };
      if (intent.actorUserId !== claim.actorUserId || JSON.stringify(intent.terms) !== JSON.stringify(versions)) return ok(err(conflict()));
      if (row.consent === null && !await deps.shipments.beginConsent(tenantId, claim, intent, authorizedSource)) return ok(err(conflict()));
      const accepted = await deps.provider.acceptRegulations(account, slot, terms.value);
      if (!accepted.ok) return accepted;
      if (!await deps.shipments.confirmConsent(tenantId, current(), intent, 'response', authorizedSource)) return ok(err(conflict()));
      return ok(ok(view(row)));
    }, providerError, false));
};

export const discardFurgonetkaShipment = async (ctx: Ctx, input: unknown, deps: FurgonetkaPurchaseDeps) => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = furgonetkaOrderInputSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const target = await findOrder(tenant.value, parsed.data.orderId, deps);
  if (!target.ok) return target;
  return await deps.shipments.discard(tenant.value, parsed.data.orderId, claimFor(ctx, parsed.data.orderId, deps))
    ? ok(view(null)) : err(conflict('Only attempts that did not reach Furgonetka can be discarded.'));
};

export const readFurgonetkaLabel = async (ctx: Ctx, input: unknown, deps: FurgonetkaPurchaseDeps) => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = furgonetkaOrderInputSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const target = await findOrder(tenant.value, parsed.data.orderId, deps);
  if (!target.ok) return target;
  const row = await deps.shipments.findByOrder(tenant.value, parsed.data.orderId);
  if (row?.boughtAt == null || row.packageId === null || row.stage === null) return err(conflict('Buy the Furgonetka shipment before requesting its label.'));
  if (row.tracking?.trackingState === 'canceled') return err(canceled());
  const { packageId, slot, stage } = row;
  return withFurgonetkaReadAccount<FurgonetkaLabelFile | null>(tenant.value, slot, row.companyId, deps.settings,
    async (account) => {
      if (stage.format === 'digital') return ok(err(validation('This shipment uses a sending code instead of a label.')));
      const pkg = await deps.provider.packageDetails(account, slot, packageId);
      if (!pkg.ok) return pkg;
      if (!packageMatches(row, pkg.value) || pkg.value.state !== 'ordered') return ok(err(conflict('Furgonetka did not confirm an active shipment.')));
      const file = await deps.provider.label(account, slot, packageId, stage.format);
      return file.ok ? ok(ok(file.value)) : file;
    }, providerError);
};

export const getFurgonetkaSendingCode = async (ctx: Ctx, input: unknown, deps: FurgonetkaPurchaseDeps) => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = furgonetkaOrderInputSchema.safeParse(input);
  if (!parsed.success) return invalid();
  const target = await findOrder(tenant.value, parsed.data.orderId, deps);
  if (!target.ok) return target;
  const row = await deps.shipments.findByOrder(tenant.value, parsed.data.orderId);
  if (row?.boughtAt == null || row.packageId === null || row.stage?.format !== 'digital') return err(conflict('Buy a digital Furgonetka shipment before requesting its sending code.'));
  if (row.tracking?.trackingState === 'canceled') return err(canceled());
  const { packageId, slot } = row;
  return withFurgonetkaReadAccount(tenant.value, slot, row.companyId, deps.settings, async (account) => {
    const pkg = await deps.provider.packageDetails(account, slot, packageId);
    if (!pkg.ok) return pkg;
    if (!packageMatches(row, pkg.value) || pkg.value.state !== 'ordered') return ok(err(conflict()));
    return ok(ok({ code: pkg.value.sendingCode }));
  }, providerError);
};
