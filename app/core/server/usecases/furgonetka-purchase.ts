import { appError, err, integrationAuth, integrationNotConfigured, integrationUnavailable, notFound, ok, orderShipmentAllowed, orderShippingSchema, validation, type AppError, type OrderListItem, type Result } from '#core/domain/index.js';
import { buildFurgonetkaPackage, furgonetkaBuyInputSchema, furgonetkaConsentInputSchema, furgonetkaOrderInputSchema, furgonetkaRefreshInputSchema, type FurgonetkaRegulation, type FurgonetkaShipmentView } from '#core/domain/furgonetka-fulfilment.js';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { FurgonetkaAccount, FurgonetkaFailure, FurgonetkaFulfilmentProvider, FurgonetkaLabelFile, FurgonetkaPackage } from '../furgonetka-ports.js';
import type { FurgonetkaTrackingJob, FurgonetkaTrackingRepository } from '../furgonetka-tracking-ports.js';
import type { IdGenerator } from '../ports.js';
import type { FurgonetkaClaim, FurgonetkaShipmentRecord, FurgonetkaShipmentRepository } from '../furgonetka-shipment-ports.js';
import { confirmFurgonetkaQuote, furgonetkaQuoteError, furgonetkaSlotFor, priceFurgonetkaPackage, type FurgonetkaQuoteDeps } from './furgonetka-fulfilment.js';
import { verifyFurgonetkaOwner, type FurgonetkaBrowser } from '../furgonetka-browser.js';
import { withFurgonetkaReadAccount } from './furgonetka-settings.js';
import { shipOrder, type ShipOrderDeps } from './order-fulfilment.js';

export type FurgonetkaPurchaseDeps = Omit<FurgonetkaQuoteDeps, 'provider'> & {
  provider: FurgonetkaFulfilmentProvider; shipments: FurgonetkaShipmentRepository; ship: ShipOrderDeps;
  ids: IdGenerator;
};

const conflict = (message = 'The Furgonetka shipment or order changed. Refresh and try again.') => appError('conflict', message);
const providerError = (reason: FurgonetkaFailure) => reason === 'unauthorized'
  ? integrationAuth('Reconnect Furgonetka in Studio.') : integrationUnavailable('Furgonetka did not confirm the operation. Refresh before taking further action.');
const invalid = () => err(validation('Invalid Furgonetka shipment request'));
const view = (row: FurgonetkaShipmentRecord | null, state?: FurgonetkaShipmentView['state']): FurgonetkaShipmentView => ({
  state: state ?? (row === null ? 'none' : row.boughtAt !== null ? 'bought' : row.charge !== null ? 'charge_pending'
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
  run: (row: FurgonetkaShipmentRecord, current: () => FurgonetkaClaim, audit: (terms: FurgonetkaRegulation[]) => void, started: FurgonetkaClaim) => Promise<Result<T, AppError>>, trackingOnly = false): Promise<Result<T, AppError>> => {
  const claim = claimFor(ctx, target.order.id, deps);
  const shipping = JSON.stringify(target.shipping);
  const acquired = await deps.shipments.acquire(tenantId, {
    ...claim, id: deps.ids.nextId(), slot: target.slot, companyId: target.service.companyId, trackingOnly,
    matchesOrder: (locked) => JSON.stringify(locked.shipping) === shipping,
  });
  if (acquired.kind !== 'acquired') return err(conflict(acquired.kind === 'lease_held' ? 'A Furgonetka operation is still in progress.' : undefined));
  const current = () => ({ ...claim, now: deps.clock.nowIso() });
  let accepted: { service: string; version: number }[] | undefined;
  try {
    return await run(acquired.shipment, current, (terms) => { accepted = terms.map(({ service, version }) => ({ service, version })); }, claim);
  } finally {
    await deps.shipments.finish(tenantId, current(), accepted);
  }
};

const packageMatches = (row: FurgonetkaShipmentRecord, pkg: FurgonetkaPackage) => row.stage !== null
  && (row.packageId === null || row.packageId === pkg.id) && row.stage.reference === pkg.reference && row.stage.serviceId === pkg.serviceId;

const termsView = (row: FurgonetkaShipmentRecord, tenantId: string, regulations: FurgonetkaRegulation[], deps: FurgonetkaPurchaseDeps) => ({
  ...view(row, 'regulations_required'), regulations,
  consent: deps.signer.fingerprint(JSON.stringify(['regulations', tenantId, row.orderId, row.slot, row.companyId, row.packageId, regulations])),
});

const saveTracking = async (tenantId: string, row: FurgonetkaShipmentRecord, pkg: FurgonetkaPackage | null, current: () => FurgonetkaClaim, deps: FurgonetkaPurchaseDeps) => {
  if (row.trackingNumber !== null || pkg?.trackingNumber == null || !packageMatches(row, pkg) || !pkg.ordered) return ok(view(row));
  if (!await deps.shipments.recordTracking(tenantId, current(), pkg.trackingNumber)) return err(conflict());
  return ok(view({ ...row, trackingNumber: pkg.trackingNumber }));
};

const refreshTracking = async (tenantId: string, account: FurgonetkaAccount & { generation: string }, row: FurgonetkaShipmentRecord,
  current: () => FurgonetkaClaim, deps: FurgonetkaPurchaseDeps, bestEffort: boolean, pkg?: FurgonetkaPackage | null) => {
  if (row.packageId === null || row.boughtAt === null) return ok(view(row));
  const saved = await saveTracking(tenantId, row, pkg ?? null, current, deps);
  if (!saved.ok) return saved;
  const result = await deps.provider.tracking(account, row.slot, row.packageId, saved.value.trackingNumber);
  if (!result.ok) return bestEffort ? saved : err(providerError(result.error));
  const observation = result.value;
  if (observation === null || Date.parse(observation.trackingObservedAt) > Date.parse(current().now) + 300_000 ||
    (row.tracking !== null && Date.parse(observation.trackingObservedAt) <= Date.parse(row.tracking.trackingObservedAt))) return saved;
  if (!await deps.shipments.recordTrackingStatus(tenantId, current(), observation, account.generation)) return err(conflict());
  return ok({ ...saved.value, ...observation });
};

const chargeResult = async (tenantId: string, account: FurgonetkaAccount & { generation: string }, row: FurgonetkaShipmentRecord, current: () => FurgonetkaClaim, deps: FurgonetkaPurchaseDeps, poll: boolean, bestEffortTracking = true) => {
  if (row.packageId === null || row.charge === null) return err(conflict());
  const { packageId, slot, charge } = row;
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
  const found = row.trackingNumber === null || row.boughtAt === null ? await deps.provider.packageDetails(account, slot, packageId) : null;
  const pkg = found?.ok === true && packageMatches(row, found.value) ? found.value : null;
  if (row.boughtAt !== null) return refreshTracking(tenantId, account, row, current, deps, bestEffortTracking, pkg);
  if (status !== 'bought' && pkg?.ordered !== true) return ok(view(row, status === 'failed' ? 'charge_failed' : 'charge_pending'));
  const confirmed = current();
  if (!await deps.shipments.confirmBought(tenantId, confirmed)) return err(conflict());
  return refreshTracking(tenantId, account, { ...row, boughtAt: confirmed.now }, current, deps, true, pkg);
};

const confirmDispatch = async (ctx: Ctx, order: OrderListItem, result: Result<FurgonetkaShipmentView, AppError>, markShipped: boolean | undefined, deps: FurgonetkaPurchaseDeps) => {
  if (!result.ok || !markShipped || result.value.state !== 'bought' || result.value.trackingNumber === null) return result;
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
  const result = await useClaim<FurgonetkaShipmentView>(ctx, tenant.value, target.value, deps, (initial, current) =>
    withFurgonetkaReadAccount(tenant.value, slot, service.companyId, deps.settings, async (account, defaults) => {
      if (initial.charge !== null) return ok(await chargeResult(tenant.value, account, initial, current, deps, false));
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
      const binding = { tenantId: tenant.value, orderId: order.id, slot, companyId: service.companyId, serviceId: service.serviceId, fingerprint, format };
      const confirm = () => confirmFurgonetkaQuote(confirmation, binding, grossCents, Date.parse(deps.clock.nowIso()), deps.signer);
      const confirmed = confirm();
      if (!confirmed.ok) return ok(confirmed);
      const connectionUnchanged = async () => {
        const latest = await deps.settings.store.read(tenant.value, slot);
        return latest?.connection.generation === account.generation && JSON.stringify(latest.connection.defaults) === JSON.stringify(defaults);
      };
      let row = initial;
      let pkg: FurgonetkaPackage;
      if (row.stage === null) {
        if (!await connectionUnchanged()) return ok(err(conflict()));
        const started = current();
        const stage = { reference: deps.settings.randomState().slice(0, 22), serviceId: service.serviceId, fingerprint, format };
        if (!await deps.shipments.beginStage(tenant.value, started, stage)) return ok(err(conflict()));
        row = { ...row, stage, stageAttemptedAt: started.now };
        const created = await deps.provider.stage(account, slot, payload, stage.reference);
        if (!created.ok || !packageMatches(row, created.value)) return ok(ok(view(row)));
        pkg = created.value;
        if (!await deps.shipments.recordPackage(tenant.value, current(), pkg.id, false)) return ok(err(conflict()));
        row = { ...row, packageId: pkg.id };
      } else if (row.packageId === null) {
        const recovered = await recover(tenant.value, account, row, current, deps);
        if (!recovered.ok) return ok(recovered);
        if (recovered.value === null) return ok(ok(view(row)));
        pkg = recovered.value;
        row = { ...row, packageId: pkg.id };
      } else {
        const details = await deps.provider.packageDetails(account, slot, row.packageId);
        if (!details.ok) return ok(err(providerError(details.error)));
        pkg = details.value;
        if (!packageMatches(row, pkg)) return ok(err(conflict()));
      }
      if (pkg.ordered) return ok(ok(view(row, 'reconciliation_required')));
      const terms = await deps.provider.regulations(account, slot, pkg.id);
      if (!terms.ok) return ok(err(providerError(terms.error)));
      if (terms.value.length !== 0) return ok(ok(termsView(row, tenant.value, terms.value, deps)));
      if (pkg.grossCents !== null && pkg.grossCents !== grossCents) return ok(err(conflict('The staged package price differs from the confirmed quote. Verify the draft price in Furgonetka.')));
      const reconfirmed = confirm();
      if (!reconfirmed.ok) return ok(reconfirmed);
      if (!await connectionUnchanged()) return ok(err(conflict()));
      const charge = { uuid: deps.ids.nextId(), grossCents };
      if (!await deps.shipments.beginCharge(tenant.value, current(), charge)) return ok(err(conflict()));
      const submitted = await deps.provider.order(account, slot, charge.uuid, pkg.id, format);
      if (!submitted.ok && submitted.error === 'terms_required') {
        if (!await deps.shipments.releaseRejectedCharge(tenant.value, current(), charge.uuid)) return ok(err(conflict()));
        const replacement = await deps.provider.regulations(account, slot, pkg.id);
        if (!replacement.ok) return replacement;
        return ok(ok(replacement.value.length === 0 ? view(row) : termsView(row, tenant.value, replacement.value, deps)));
      }
      return ok(await chargeResult(tenant.value, account, { ...row, charge }, current, deps, true));
    }, providerError, false));
  return confirmDispatch(ctx, order, result, markShipped, deps);
};

const recover = async (tenantId: string, account: FurgonetkaAccount, row: FurgonetkaShipmentRecord, current: () => FurgonetkaClaim, deps: FurgonetkaPurchaseDeps) => {
  if (row.stage === null || row.stageAttemptedAt === null) return ok(null);
  const pkg = await deps.provider.recoverPackage(account, row.slot, row.stage, row.stageAttemptedAt);
  if (!pkg.ok) return err(providerError(pkg.error));
  if (pkg.value === null || !packageMatches(row, pkg.value)) return ok(null);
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
  if (existing?.stage == null) return ok(view(existing));
  const result = await useClaim<FurgonetkaShipmentView>(ctx, tenant.value, target.value, deps, (row, current) =>
    withFurgonetkaReadAccount(tenant.value, slot, service.companyId, deps.settings, async (account) => {
      if (row.charge !== null) return ok(await chargeResult(tenant.value, account, row, current, deps, false, parsed.data.markShipped === true));
      const adopted = row.packageId === null ? await recover(tenant.value, account, row, current, deps) : ok(null);
      if (!adopted.ok) return ok(adopted);
      const packageId = row.packageId ?? adopted.value?.id ?? null;
      if (packageId === null) return ok(ok(view(row)));
      const terms = await deps.provider.regulations(account, slot, packageId);
      if (!terms.ok) return terms;
      const stage = { ...row, packageId };
      return ok(ok(terms.value.length === 0 ? view(stage) : termsView(stage, tenant.value, terms.value, deps)));
    }, providerError, false));
  return confirmDispatch(ctx, order, result, parsed.data.markShipped, deps);
};

export const refreshQueuedFurgonetkaShipment = async (job: FurgonetkaTrackingJob, deps: FurgonetkaPurchaseDeps, queue: FurgonetkaTrackingRepository): Promise<void> => {
  const { tenantId, orderId, binding } = job;
  const target = await findOrder(tenantId, orderId, deps);
  if (!target.ok || target.value.slot !== binding.slot || target.value.service.companyId !== binding.companyId) return;
  await useClaim(null, tenantId, target.value, deps, async (row, current, _audit, started) => {
    const result = await withFurgonetkaReadAccount(tenantId, row.slot, row.companyId, deps.settings, async (account) => {
      if (account.generation !== binding.generation || row.boughtAt === null || row.packageId === null) return ok(err(conflict()));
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
  const target = await findOrder(tenantId, parsed.data.orderId, deps);
  if (!target.ok) return target;
  const existing = await deps.shipments.findByOrder(tenantId, target.value.order.id);
  if (existing?.packageId == null || existing.charge !== null) return err(conflict());
  const { slot, service } = target.value;
  return useClaim<FurgonetkaShipmentView>(ctx, tenantId, target.value, deps, (row, _current, audit) =>
    withFurgonetkaReadAccount(tenantId, slot, service.companyId, deps.settings, async (account) => {
      if (row.packageId === null || row.charge !== null) return ok(err(conflict()));
      const terms = await deps.provider.regulations(account, slot, row.packageId);
      if (!terms.ok) return terms;
      if (terms.value.length === 0) return ok(ok(view(row)));
      const current = termsView(row, tenantId, terms.value, deps);
      if (parsed.data.consent !== current.consent) return ok(err(conflict('Furgonetka regulations changed. Review the current version before accepting.')));
      const latest = await deps.settings.store.read(tenantId, slot);
      if (latest?.connection.generation !== account.generation) return ok(err(conflict()));
      const accepted = await deps.provider.acceptRegulations(account, slot, terms.value);
      if (!accepted.ok) return accepted;
      audit(terms.value);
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
  const { packageId, slot, stage } = row;
  return withFurgonetkaReadAccount<FurgonetkaLabelFile | null>(tenant.value, slot, row.companyId, deps.settings,
    async (account) => stage.format === 'digital' ? ok(err(validation('This shipment uses a sending code instead of a label.'))) :
      deps.provider.label(account, slot, packageId, stage.format).then((file) => file.ok ? ok(ok(file.value)) : file), providerError);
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
  const { packageId, slot } = row;
  return withFurgonetkaReadAccount(tenant.value, slot, row.companyId, deps.settings, async (account) => {
    const pkg = await deps.provider.packageDetails(account, slot, packageId);
    if (!pkg.ok) return pkg;
    if (!packageMatches(row, pkg.value)) return ok(err(conflict()));
    return ok(ok({ code: pkg.value.sendingCode }));
  }, providerError);
};
