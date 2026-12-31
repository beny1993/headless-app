// Admin order routes — read one order in full (the deliberate admin projection),
// and move it through the state machine. Mounted under `/admin/*` behind
// `requireAdmin` in ../index.ts, so the guard runs before every handler here
// (401 without a session, 403 without the admin role) and nothing below re-checks
// authorization.
//
// Route pattern as elsewhere (./orders.ts, ./admin-products.ts): a `createRoute`
// definition plus a separate typed `RouteHandler`. `z` from `zod`, not from
// `@hono/zod-openapi` (see ../envelope.ts).
//
// The admin orders LIST is not here: the list page reads `OrderDao.pageForAdmin`
// directly server-side (the products-page precedent), so there is no list API to
// keep in step. What must be an API is the transition (a client mutation) and the
// by-id read (the projection the security pass probes).
import { deliveryMethodSchema } from '@/lib/orders/delivery-method';
import { TRACKING_CODE_REQUIRED_MESSAGE } from '@/lib/orders/tracking';
import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { Env } from 'hono';
import { z } from 'zod';
import {
  adminTransitionBodySchema,
  CANCELLATION_REASON_REQUIRED_MESSAGE,
  orderStatusSchema,
  paymentMethodSchema,
  paymentStatusSchema,
} from '@/lib/orders/order-status';
import { adminMoveOrder, confirmPayment } from '@/logic/orders/lifecycle';
import { getAdminOrder, type AdminOrder } from '@/logic/orders/get-admin-order';
import { apiError, apiSuccess, apiSuccessSchema } from '../envelope';
import {
  IdParamSchema,
  errorResponse,
  openapiObject,
} from '../route-responses';
import type { AuthedEnv } from '../middleware/auth';

/** User-facing copy, so Persian. */
const ADMIN_ORDER_NOT_FOUND_MESSAGE = 'سفارش یافت نشد';
/** The target is not an admin-triggerable next status from the order's current one. */
const ILLEGAL_TRANSITION_MESSAGE =
  'این تغییر وضعیت مجاز نیست؛ فقط وضعیت‌های بعدیِ مجاز قابل انتخاب‌اند.';
/** The order moved under the operator before the change was applied. */
const TRANSITION_CONFLICT_MESSAGE =
  'وضعیت سفارش هم‌زمان تغییر کرده است؛ صفحه را تازه کن و دوباره تلاش کن.';
/** A card-to-card order shipped before its transfer was confirmed. */
const PAYMENT_UNCONFIRMED_MESSAGE =
  'اول رسید را بررسی و «تأیید پرداخت» را بزن، بعد سفارش را ارسال کن.';
/** «تأیید پرداخت» on an order that has no card-to-card transfer to confirm now. */
const NOTHING_TO_CONFIRM_MESSAGE =
  'فقط پرداخت کارت به کارتِ سفارشی که رسیدش رسیده و هنوز ارسال نشده قابل تأیید است.';

const AdminOrderItemSchema = z
  .object({
    productId: z.uuid(),
    title: z.string(),
    sku: z.string(),
    unitPrice: z.number().int().positive(),
    qty: z.number().int().positive(),
  })
  .openapi('AdminOrderItem');

// The admin payment view — wider than the customer's `{method,status,paidAt}`:
// authority, refId, method, amount and the masked card, for reconciliation and
// support. `gatewayResponse` (the raw gateway blob) is NOT here — the projection
// in `getAdminOrder` never carries it.
const AdminPaymentSchema = z
  .object({
    method: paymentMethodSchema,
    status: paymentStatusSchema,
    amount: z.number().int().nonnegative(),
    authority: z.string().nullable(),
    refId: z.string().nullable(),
    /** «شناسه پرداخت»: the shop's own for card to card, else the ref id. */
    reference: z.string().nullable(),
    cardPan: z.string().nullable(),
    failureReason: z.string().nullable(),
    needsManualRefund: z.boolean(),
    paidAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi('AdminPayment');

// A receipt for the admin: its type and size on top of the shopper's view, and
// still no storage key — the bytes are read by id at the admin receipt route.
const AdminReceiptSchema = z
  .object({
    id: z.uuid(),
    contentType: z.string(),
    size: z.number().int().positive(),
    createdAt: z.iso.datetime(),
  })
  .openapi('AdminOrderReceipt');

const AdminOrderDetailSchema = z
  .object({
    orderId: z.uuid(),
    orderNo: z.number().int().positive(),
    status: orderStatusSchema,
    paymentMethod: paymentMethodSchema,
    deliveryMethod: deliveryMethodSchema,
    subtotal: z.number().int().positive(),
    shippingFee: z.number().int().nonnegative(),
    discount: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    discountCode: z.string().nullable(),
    provinceId: z.number().int().positive().nullable(),
    provinceName: z.string(),
    recipientName: z.string(),
    recipientPhone: z.string(),
    city: z.string(),
    postalCode: z.string().nullable(),
    addressLine: z.string(),
    /** Why an admin cancelled it; null unless it was cancelled with a reason. */
    cancellationReason: z.string().nullable(),
    /** The shopper's own note from checkout; null when they left none. */
    customerNote: z.string().nullable(),
    /** The post's tracking code, set when a post order shipped; else null. */
    trackingCode: z.string().nullable(),
    createdAt: z.iso.datetime(),
    items: z.array(AdminOrderItemSchema),
    payments: z.array(AdminPaymentSchema),
    receipts: z.array(AdminReceiptSchema),
  })
  .openapi('AdminOrderDetail');

/** The admin order shape the detail page and the transition endpoint return. */
type AdminOrderDetailResponse = z.infer<typeof AdminOrderDetailSchema>;

/** AdminOrder → the wire projection: internal columns already dropped, Dates to ISO. */
const toAdminOrderResponse = (order: AdminOrder): AdminOrderDetailResponse => ({
  orderId: order.id,
  orderNo: order.orderNo,
  status: order.status,
  paymentMethod: order.paymentMethod,
  deliveryMethod: order.deliveryMethod,
  subtotal: order.subtotal,
  shippingFee: order.shippingFee,
  discount: order.discount,
  total: order.total,
  discountCode: order.discountCode,
  provinceId: order.provinceId,
  provinceName: order.provinceName,
  recipientName: order.recipientName,
  recipientPhone: order.recipientPhone,
  city: order.city,
  postalCode: order.postalCode,
  addressLine: order.addressLine,
  cancellationReason: order.cancellationReason,
  customerNote: order.customerNote,
  trackingCode: order.trackingCode,
  createdAt: order.createdAt.toISOString(),
  items: order.items.map((item) => ({
    productId: item.productId,
    title: item.title,
    sku: item.sku,
    unitPrice: item.unitPrice,
    qty: item.qty,
  })),
  payments: order.payments.map((payment) => ({
    method: payment.method,
    status: payment.status,
    amount: payment.amount,
    authority: payment.authority,
    refId: payment.refId,
    reference: payment.reference,
    cardPan: payment.cardPan,
    failureReason: payment.failureReason,
    needsManualRefund: payment.needsManualRefund,
    paidAt: payment.paidAt ? payment.paidAt.toISOString() : null,
    createdAt: payment.createdAt.toISOString(),
  })),
  receipts: order.receipts.map((receipt) => ({
    id: receipt.id,
    contentType: receipt.contentType,
    size: receipt.size,
    createdAt: receipt.createdAt.toISOString(),
  })),
});

// ── Detail read ─────────────────────────────────────────────────────────────

export const adminOrderDetailRoute = createRoute({
  method: 'get',
  path: '/admin/orders/{id}',
  tags: ['admin'],
  summary: 'Read one order in full — admin projection (admin only)',
  request: { params: IdParamSchema },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: apiSuccessSchema(
            AdminOrderDetailSchema,
            'AdminOrderDetailResponse',
          ),
        },
      },
      description: 'The order with item snapshots and the admin payment view',
    },
    400: errorResponse('The id is not a valid uuid'),
    401: errorResponse('No session'),
    403: errorResponse('Signed in, but not an admin'),
    404: errorResponse('No such order'),
  },
});

export const adminOrderDetailHandler: RouteHandler<
  typeof adminOrderDetailRoute,
  Env & AuthedEnv
> = async (c) => {
  const { id } = c.req.valid('param');
  const order = await getAdminOrder(id);
  if (!order) return c.json(apiError(ADMIN_ORDER_NOT_FOUND_MESSAGE), 404);
  return c.json(apiSuccess(toAdminOrderResponse(order)), 200);
};

// ── Status transition ────────────────────────────────────────────────────────

/**
 * The body is the panel's own schema (`adminTransitionBodySchema`), rebuilt here
 * only to register it with the document — so the control and this route can
 * never disagree on what a valid request is, `reason` included.
 */
const TransitionBodySchema = openapiObject(
  adminTransitionBodySchema,
  'AdminOrderTransition',
);

export const adminOrderTransitionRoute = createRoute({
  method: 'post',
  path: '/admin/orders/{id}/transitions',
  tags: ['admin'],
  summary: 'Move an order to a legal next status (admin only)',
  request: {
    params: IdParamSchema,
    body: {
      content: { 'application/json': { schema: TransitionBodySchema } },
      required: true,
    },
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: apiSuccessSchema(
            AdminOrderDetailSchema,
            'AdminOrderTransitioned',
          ),
        },
      },
      description: 'The order after the transition',
    },
    400: errorResponse(
      'Invalid body, an illegal transition from the current status, a ' +
        'cancel without a reason, a post order shipped without a tracking ' +
        'code, or a card-to-card order shipped before its payment was confirmed',
    ),
    401: errorResponse('No session'),
    403: errorResponse('Signed in, but not an admin'),
    404: errorResponse('No such order'),
    409: errorResponse('The order moved before the change could be applied'),
  },
});

export const adminOrderTransitionHandler: RouteHandler<
  typeof adminOrderTransitionRoute,
  Env & AuthedEnv
> = async (c) => {
  const { id } = c.req.valid('param');
  const { to, reason, trackingCode } = c.req.valid('json');

  const result = await adminMoveOrder(id, to, { reason, trackingCode });
  switch (result.outcome) {
    case 'not_found':
      return c.json(apiError(ADMIN_ORDER_NOT_FOUND_MESSAGE), 404);
    case 'illegal':
      return c.json(apiError(ILLEGAL_TRANSITION_MESSAGE), 400);
    case 'reason_required':
      return c.json(apiError(CANCELLATION_REASON_REQUIRED_MESSAGE), 400);
    case 'tracking_required':
      return c.json(apiError(TRACKING_CODE_REQUIRED_MESSAGE), 400);
    case 'payment_unconfirmed':
      return c.json(apiError(PAYMENT_UNCONFIRMED_MESSAGE), 400);
    case 'conflict':
      return c.json(apiError(TRANSITION_CONFLICT_MESSAGE), 409);
    case 'ok': {
      // Re-read for the response projection. A null here means the order was
      // deleted between the commit and this read — vanishingly unlikely, and 404
      // is the honest answer.
      const order = await getAdminOrder(id);
      if (!order) return c.json(apiError(ADMIN_ORDER_NOT_FOUND_MESSAGE), 404);
      return c.json(apiSuccess(toAdminOrderResponse(order)), 200);
    }
  }
};

// ── Payment confirmation ─────────────────────────────────────────────────────

export const adminOrderConfirmPaymentRoute = createRoute({
  method: 'post',
  path: '/admin/orders/{id}/confirm-payment',
  tags: ['admin'],
  summary:
    "Confirm a processing card-to-card order's transfer (admin only); " +
    'idempotent, tells the shopper once',
  request: { params: IdParamSchema },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: apiSuccessSchema(
            AdminOrderDetailSchema,
            'AdminOrderPaymentConfirmed',
          ),
        },
      },
      description: 'The order with its payment confirmed',
    },
    400: errorResponse(
      'Not a card-to-card order in processing: nothing to confirm',
    ),
    401: errorResponse('No session'),
    403: errorResponse('Signed in, but not an admin'),
    404: errorResponse('No such order'),
  },
});

export const adminOrderConfirmPaymentHandler: RouteHandler<
  typeof adminOrderConfirmPaymentRoute,
  Env & AuthedEnv
> = async (c) => {
  const { id } = c.req.valid('param');
  const result = await confirmPayment(id);
  switch (result.outcome) {
    case 'not_found':
      return c.json(apiError(ADMIN_ORDER_NOT_FOUND_MESSAGE), 404);
    case 'illegal':
      return c.json(apiError(NOTHING_TO_CONFIRM_MESSAGE), 400);
    case 'ok':
    case 'already_confirmed': {
      const order = await getAdminOrder(id);
      if (!order) return c.json(apiError(ADMIN_ORDER_NOT_FOUND_MESSAGE), 404);
      return c.json(apiSuccess(toAdminOrderResponse(order)), 200);
    }
  }
};
