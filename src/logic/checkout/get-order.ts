// The read behind GET /api/orders/:id — the checkout result pages and account
// order history. Two DAOs (the order + its payment attempts), so it lives in
// src/logic/, not the route handler.
//
// Two security rules are load-bearing here:
//   · **Owner-scoped.** A session alone is never authorization — customers get
//     sessions too — so the order's `userId` must equal the caller's. A mismatch
//     returns `null`, which the route answers 404, the same as a missing order:
//     404-not-403 so the read never leaks that someone else's order exists.
//   · **Projection, never the raw row.** A payment row holds gateway secrets
//     (`authority`, `cardPan`, `gatewayResponse`, `failureReason`); this returns
//     only `{ method, status, paidAt, reference }`, so those can never reach a
//     client. `reference` is «شناسه پرداخت» (`paymentReference`): Zarinpal's
//     ref id once verified — the receipt number the gateway itself shows the
//     payer, so no secret — or the shop's own for card to card.
//     A receipt row holds its storage key; this returns only `{ id, createdAt }`.
import { OrderDao } from '@/db/dao/OrderDao';
import { PaymentDao } from '@/db/dao/PaymentDao';
import { ProductDao } from '@/db/dao/ProductDao';
import { ReceiptDao } from '@/db/dao/ReceiptDao';
import type { OrderItem, OrderWithItems } from '@/db/schema/orders';
import type { PaymentMethod, PaymentStatus } from '@/lib/orders/order-status';
import { paymentReference } from '@/lib/orders/payment-reference';

/** A payment attempt as a customer may see it — no gateway secrets. */
export type SafePayment = {
  method: PaymentMethod;
  status: PaymentStatus;
  paidAt: Date | null;
  /**
   * «شناسه پرداخت» (`paymentReference`): the shop's own for card to card, the
   * gateway's ref id for a verified Zarinpal payment — printed on the payer's
   * bank receipt anyway, so not a secret. The authority never travels here.
   */
  reference: string | null;
};

/**
 * A card-to-card receipt as its uploader may see it: the id (the last segment
 * of the authenticated URL that serves it) and when it arrived. Never the
 * storage key — nothing a customer holds can name the object.
 */
export type SafeReceipt = { id: string; createdAt: Date };

/**
 * An order the caller owns, with its item snapshots, safe payment view and
 * receipts. `cancellationReason` rides along on the row: the admin wrote it for
 * this shopper to read.
 */
export type OwnedOrder = Omit<OrderWithItems, 'items'> & {
  /** Each line with its product's current first photo, when it has one. */
  items: (OrderItem & { imageKey?: string })[];
  payments: SafePayment[];
  receipts: SafeReceipt[];
};

/**
 * The order `orderId` for `userId`, or `null` if it does not exist or belongs to
 * someone else — the two are deliberately indistinguishable to the caller.
 * `userId` comes from the authenticated session, never the URL.
 */
export const getOwnedOrder = async (
  orderId: string,
  userId: string,
): Promise<OwnedOrder | null> => {
  const order = await OrderDao.getById(orderId);
  if (!order || order.userId !== userId) return null;

  const payments: SafePayment[] = (await PaymentDao.listByOrder(orderId)).map(
    (payment) => ({
      method: payment.method,
      status: payment.status,
      paidAt: payment.paidAt,
      reference: paymentReference(payment),
    }),
  );
  const receipts: SafeReceipt[] = (await ReceiptDao.listByOrder(orderId)).map(
    ({ id, createdAt }) => ({ id, createdAt }),
  );

  // The snapshot holds no photo: each line shows its product's current one.
  const covers = await ProductDao.coverImageKeys(
    order.items.map((item) => item.productId),
  );
  const items = order.items.map((item) => {
    const imageKey = covers.get(item.productId);
    return imageKey ? { ...item, imageKey } : item;
  });

  return { ...order, items, payments, receipts };
};
