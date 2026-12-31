// The read behind the admin order detail — the page and GET /api/admin/orders/:id
// both consume it, and it is what the admin transition endpoint returns. Two DAOs
// (the order + its payment attempts), so it lives in src/logic/, like getOwnedOrder.
//
// This is the DELIBERATE ADMIN PROJECTION, and it is wider than the customer's
// (`OwnedOrder`, which exposes only `{ method, status, paidAt, reference }`): an operator
// legitimately needs the gateway authority, ref id, method, amount and the masked
// card to reconcile a payment or answer support. But it is STILL a projection,
// not the raw row — `gatewayResponse` (the verbatim gateway blob) and the internal
// row ids/timestamps are dropped by the explicit field map below, so they can
// never reach a client, and — since the page reads THIS, not the raw row — never
// ride along in an RSC payload either. Not owner-scoped: the admin may read any
// order (that is the point), keyed by the uuid `id`, authorized by `requireAdmin`.
import { z } from 'zod';
import { OrderDao } from '@/db/dao/OrderDao';
import { PaymentDao } from '@/db/dao/PaymentDao';
import { ReceiptDao } from '@/db/dao/ReceiptDao';
import type { OrderWithItems, Payment } from '@/db/schema/orders';
import { adminActions, type AdminActions } from '@/lib/orders/admin-actions';
import { orderStage } from '@/lib/orders/order-stage';
import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
} from '@/lib/orders/order-status';
import { paymentReference } from '@/lib/orders/payment-reference';

/** A payment attempt as an ADMIN may see it — everything but the raw gateway blob. */
export type AdminPayment = {
  method: PaymentMethod;
  status: PaymentStatus;
  /** Integer Toman. */
  amount: number;
  /** Zarinpal's authority id (its per-attempt idempotency key); null for COD. */
  authority: string | null;
  /** Gateway reference id, set on a successful verify. */
  refId: string | null;
  /** «شناسه پرداخت» as the shopper reads it too (`paymentReference`). */
  reference: string | null;
  /** Masked card number the gateway returned, if any. */
  cardPan: string | null;
  failureReason: string | null;
  needsManualRefund: boolean;
  /**
   * Why, for the banner's words: money the gateway settled for an order
   * already gone (`late_payment`), or a paid payment whose order was then
   * cancelled (`cancelled_after_payment`). `null` when no refund is owed.
   */
  manualRefund: 'late_payment' | 'cancelled_after_payment' | null;
  paidAt: Date | null;
  createdAt: Date;
};

/**
 * A card-to-card receipt as an admin sees it: what it is and how big, for the
 * list on the order page. Not the storage key — the admin reads the bytes
 * through the authenticated route by id, like the shopper.
 */
export type AdminReceipt = {
  id: string;
  contentType: string;
  size: number;
  createdAt: Date;
};

/**
 * An order with its item snapshots, the admin payment view, its receipts and
 * what the admin may do to it now — the actions the page's control renders
 * and `adminMoveOrder` refuses by.
 */
export type AdminOrder = OrderWithItems & {
  payments: AdminPayment[];
  receipts: AdminReceipt[];
  actions: AdminActions;
};

const refundFlagSchema = z
  .object({ needsManualRefund: z.boolean().catch(false) })
  .catch({ needsManualRefund: false });

/** The refund a payment owes, and why (`AdminPayment.manualRefund`). */
const manualRefundOf = (
  payment: Payment,
  orderStatus: OrderStatus,
): Pick<AdminPayment, 'needsManualRefund' | 'manualRefund'> => {
  const manualRefund = refundFlagSchema.parse(payment.gatewayResponse)
    .needsManualRefund
    ? 'late_payment'
    : orderStatus === ORDER_STATUSES.CANCELLED &&
        payment.status === PAYMENT_STATUSES.PAID
      ? 'cancelled_after_payment'
      : null;
  return { needsManualRefund: manualRefund !== null, manualRefund };
};

/**
 * Payment row → the admin projection. `gatewayResponse` is deliberately dropped.
 *
 * `needsManualRefund` is the gateway's flag (money that arrived for an order
 * already gone), or a paid payment on a cancelled order: a card-to-card
 * transfer the admin confirmed and then cancelled (Benyamin, 2026-10-31 — a
 * cancel after «تأیید پرداخت» stays allowed and asks for the refund), or a
 * paid Zarinpal order cancelled by hand.
 */
const toAdminPayment = (
  payment: Payment,
  orderStatus: OrderStatus,
): AdminPayment => ({
  method: payment.method,
  status: payment.status,
  amount: payment.amount,
  authority: payment.authority,
  refId: payment.refId,
  reference: paymentReference(payment),
  cardPan: payment.cardPan,
  failureReason: payment.failureReason,
  ...manualRefundOf(payment, orderStatus),
  paidAt: payment.paidAt,
  createdAt: payment.createdAt,
});

/**
 * One order in full for the admin, or `null` when no order has that id. Keyed by
 * the uuid `id`, never the enumerable `order_no`. The caller (page or route) is
 * behind `requireAdmin`, so there is no owner scoping here — an admin sees every
 * order.
 */
export const getAdminOrder = async (
  orderId: string,
): Promise<AdminOrder | null> => {
  const order = await OrderDao.getById(orderId);
  if (!order) return null;

  const payments = (await PaymentDao.listByOrder(orderId)).map((payment) =>
    toAdminPayment(payment, order.status),
  );
  const receipts = (await ReceiptDao.listByOrder(orderId)).map(
    ({ id, contentType, size, createdAt }) => ({
      id,
      contentType,
      size,
      createdAt,
    }),
  );
  return {
    ...order,
    payments,
    receipts,
    actions: adminActions(orderStage({ ...order, payments })),
  };
};
