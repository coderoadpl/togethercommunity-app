import {
  appError,
  carrierShipmentAllowed,
  correctOrderPersonalizationInputSchema,
  emailBrandingFrom,
  err,
  notFound,
  ok,
  orderDeliveryDetails,
  orderLineLabel,
  orderLineQuantity,
  orderPersonalizationSummary,
  orderShipmentAllowed,
  orderShipmentSendsMail,
  packingListQuerySchema,
  productLines,
  resolveEmailLanguage,
  SALES_LINK_TIME_ZONE,
  shipmentSeenMoving,
  shipmentTrackingUrl,
  shipOrderInputSchema,
  validation,
  type AppError,
  type OrderExportFile,
  type OrderListItem,
  type OrderShipment,
  type ShippingCarrier,
  type Result,
} from '#core/domain/index.js';
import { neutralizeFormula, quoteCsv } from '#core/domain/csv.js';
import type { ShipmentProvider } from '#core/domain/furgonetka-fulfilment.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { OrderFulfilmentRepository, OrderPersonalizationRepository, OrderShipmentEmail } from '../order-fulfilment-ports.js';
import type { Clock, IdGenerator, MemberRepository, OrderDetailRepository, OrderRepository, TenantRepository } from '../ports.js';
import type { ShipmentTrackingRepository } from '../shipment-tracking-ports.js';
import { surfaceUrl } from '../surface-links.js';
import type { SurfaceOriginDeps } from '../surface-origin.js';

export interface ShipOrderDeps {
  surfaceOrigins: SurfaceOriginDeps;
  orderDetails: OrderDetailRepository;
  fulfilment: OrderFulfilmentRepository;
  members: Pick<MemberRepository, 'findById'>;
  tenants: Pick<TenantRepository, 'findSettings'>;
  ids: IdGenerator;
  clock: Clock;
  dispatchEmail(): void;
}

const orderItems = (order: OrderListItem): { name: string; quantity: number }[] => {
  const items = productLines(order.lines ?? []).map((line) => ({ name: line.name, quantity: orderLineQuantity(line) }));
  return items.length > 0 ? items : [{ name: order.productTitle, quantity: 1 }];
};

const shipmentEmail = async (
  tenant: { id: string; slug: string | null; name: string | null },
  order: OrderListItem,
  shipment: OrderShipment & { carrier: ShippingCarrier },
  deps: ShipOrderDeps,
): Promise<Result<OrderShipmentEmail | null, AppError>> => {
  if (!orderShipmentSendsMail(order, shipment.carrier)) return ok(null);
  if (order.shipping == null) return err(validation('Order has no delivery details'));
  const [member, settings] = await Promise.all([
    deps.members.findById(tenant.id, order.memberId),
    deps.tenants.findSettings(tenant.id),
  ]);
  const tenantBaseUrl = await surfaceUrl(tenant, 'member', '/', deps.surfaceOrigins);
  return ok({
    id: deps.ids.nextId(),
    to: member?.email ?? order.memberEmail,
    payload: {
      kind: 'order-shipped',
      language: resolveEmailLanguage(member?.language, settings?.defaultLanguage),
      tenantName: tenant.name ?? '',
      shipment: {
        orderNumber: order.id,
        items: orderItems(order).map(orderLineLabel),
        delivery: orderDeliveryDetails(order.shipping),
        carrier: shipment.carrier,
        trackingNumber: shipment.trackingNumber,
        trackingUrl: shipmentTrackingUrl(shipment),
      },
      ...(settings === null ? {} : { branding: emailBrandingFrom(settings, tenantBaseUrl) }),
    },
  });
};

const shipOrderForTenant = async (
  tenantId: string,
  tenantIdentity: Pick<Ctx['identity'], 'userId' | 'tenantSlug' | 'tenantName'>,
  input: { orderId: string; carrier: ShippingCarrier; trackingNumber: string; observation?: { trackingEventId: string; seenMoving: boolean } },
  deps: ShipOrderDeps,
): Promise<Result<{ order: OrderListItem }, AppError>> => {
  const order = await deps.orderDetails.findById(tenantId, input.orderId);
  if (order === null) return err(notFound('Order was not found'));
  const { observation } = input;
  if (observation !== undefined && order.fulfilmentStatus === 'shipped') {
    return order.shipment?.carrier === input.carrier && order.shipment.trackingNumber === input.trackingNumber
      ? ok({ order })
      : err(appError('fulfilment_conflict', 'This order was already dispatched with different tracking details.'));
  }
  const allowed = observation === undefined ? orderShipmentAllowed(order) : carrierShipmentAllowed(order);
  if (!allowed.ok) return allowed;
  const shipment = { carrier: input.carrier, trackingNumber: input.trackingNumber, shippedAt: deps.clock.nowIso(), shippedBy: tenantIdentity.userId };
  const email = observation?.seenMoving === false ? ok(null)
    : await shipmentEmail({ id: tenantId, slug: tenantIdentity.tenantSlug, name: tenantIdentity.tenantName }, order, shipment, deps);
  if (!email.ok) return email;
  const shipped = await deps.fulfilment.ship(tenantId, { orderId: order.id, eventId: deps.ids.nextId(), shipment, email: email.value,
    ...(observation === undefined ? {} : { trackingEventId: observation.trackingEventId }),
  });
  if (!shipped.ok) return shipped;
  if (email.value !== null) deps.dispatchEmail();
  return ok({ order: shipped.value });
};

export const shipOrder = async (
  ctx: Ctx,
  input: unknown,
  deps: ShipOrderDeps,
): Promise<Result<{ order: OrderListItem }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = shipOrderInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid shipment', parsed.error.flatten()));
  return shipOrderForTenant(tenant.value, ctx.identity, parsed.data, deps);
};

const TRACKING_PROVIDER_BY_CARRIER: Record<'inpost' | 'furgonetka', ShipmentProvider> = {
  inpost: 'inpost_shipx',
  furgonetka: 'furgonetka',
};

export const shipOrderFromCarrier = async (
  tenantId: string,
  input: { orderId: string; carrier: 'inpost' | 'furgonetka'; trackingNumber: string; trackingEventId: string; providerShipmentId: string },
  deps: ShipOrderDeps & { tenantLookup: Pick<TenantRepository, 'findById'>; tracking: Pick<ShipmentTrackingRepository, 'listInStoredOrder'> | undefined },
): Promise<Result<{ order: OrderListItem }, AppError>> => {
  const parsed = shipOrderInputSchema.safeParse({ orderId: input.orderId, carrier: input.carrier, trackingNumber: input.trackingNumber });
  if (!parsed.success || parsed.data.trackingNumber !== input.trackingNumber) return err(validation('Invalid carrier shipment'));
  const tenant = await deps.tenantLookup.findById(tenantId);
  if (tenant === null) return err(notFound('Tenant was not found'));
  const seenMoving = shipmentSeenMoving(await deps.tracking?.listInStoredOrder(tenantId, input.orderId) ?? [], {
    provider: TRACKING_PROVIDER_BY_CARRIER[input.carrier], providerShipmentId: input.providerShipmentId,
  });
  return shipOrderForTenant(tenantId, { userId: 'shipment-tracking', tenantSlug: tenant.slug, tenantName: tenant.name }, {
    orderId: input.orderId, carrier: input.carrier, trackingNumber: input.trackingNumber,
    observation: { trackingEventId: input.trackingEventId, seenMoving },
  }, deps);
};

export const correctOrderPersonalization = async (
  ctx: Ctx,
  input: unknown,
  deps: { personalizations: OrderPersonalizationRepository; clock: Clock },
): Promise<Result<{ order: OrderListItem }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = correctOrderPersonalizationInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid personalisation correction', parsed.error.flatten()));
  const corrected = await deps.personalizations.correctPersonalization(tenant.value, {
    ...parsed.data,
    editedAt: deps.clock.nowIso(),
    editedBy: ctx.identity.userId,
  });
  return corrected.ok ? ok({ order: corrected.value }) : corrected;
};

const PACKING_LIST_COLUMNS = [
  'order_number',
  'paid_at',
  'buyer_name',
  'email',
  'phone',
  'delivery',
  'pickup_point_code',
  'pickup_point_address',
  'shipping_name',
  'address_line1',
  'address_line2',
  'postal_code',
  'city',
  'country',
  'items',
  'notes',
  'quantity',
  'personalization',
];

const warsawDateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: SALES_LINK_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

const paidAtOf = (order: OrderListItem): string => order.paidAt ?? order.createdAt;

const packingListRow = (order: OrderListItem): string[] => {
  const shipping = order.shipping ?? null;
  const address = shipping?.address ?? null;
  const items = orderItems(order);
  return [
    order.id,
    warsawDateTime.format(new Date(paidAtOf(order))),
    order.memberName ?? '',
    order.memberEmail,
    shipping?.phone ?? '',
    shipping?.label ?? '',
    shipping?.pickupPoint?.code ?? '',
    shipping?.pickupPoint?.address ?? '',
    address?.name ?? '',
    address?.line1 ?? '',
    address?.line2 ?? '',
    address?.postalCode ?? '',
    address?.city ?? '',
    address?.country ?? '',
    items.map((item) => `${item.name} × ${String(item.quantity)}`).join('; '),
    '',
    String(items.reduce((units, item) => units + item.quantity, 0)),
    orderPersonalizationSummary(productLines(order.lines ?? [])),
  ];
};

const packingListCsv = (orders: readonly OrderListItem[]): string =>
  [
    PACKING_LIST_COLUMNS.join(','),
    ...orders
      .toSorted((left, right) => paidAtOf(left).localeCompare(paidAtOf(right)) || left.id.localeCompare(right.id))
      .map((order) => packingListRow(order).map((value) => quoteCsv(neutralizeFormula(value))).join(',')),
  ].join('\n');

const PACKING_LIST_PAGE_SIZE = 100;

export const exportPackingList = async (
  ctx: Ctx,
  query: unknown,
  deps: { orders: Pick<OrderRepository, 'list'> },
): Promise<Result<OrderExportFile, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:export');
  if (!tenant.ok) return tenant;
  const parsed = packingListQuerySchema.safeParse(query);
  if (!parsed.success) return err(validation('Invalid packing list query', parsed.error.flatten()));
  const page = (number: number) => deps.orders.list(tenant.value, {
    mode: parsed.data.mode,
    fulfilmentStatus: parsed.data.fulfilmentStatus,
    page: number,
    pageSize: PACKING_LIST_PAGE_SIZE,
  });
  const first = await page(1);
  const pageCount = Math.ceil(first.total / PACKING_LIST_PAGE_SIZE);
  const remaining = await Promise.all(Array.from({ length: Math.max(0, pageCount - 1) }, (_value, index) => page(index + 2)));
  const orders = [...first.orders, ...remaining.flatMap((result) => result.orders)];
  return ok({
    filename: `packing-list-${ctx.identity.tenantSlug ?? tenant.value}.csv`,
    mimeType: 'text/csv; charset=utf-8',
    content: packingListCsv(orders),
  });
};
