// The order lifecycle: every way a person or a sweep moves an order, as one
// named command each. A route or a sweep calls its command and maps the
// outcome; it never locks, guards, flips a payment or notifies on its own.
//
// Each command owns, in this order:
//   1. its transaction and its lock — `OrderDao.lockFacts` (`no key update`,
//      owner-scoped for the shopper's commands), except the receipt sweep,
//      whose lock is the CAS's own UPDATE;
//   2. its guards, answered as an outcome, never thrown;
//   3. the move itself through `transitionOrder` (state-machine.ts — the CAS,
//      the sorted restock and the delivery settle stay there, the core) and
//      any payment flip, in the same transaction;
//   4. what it tells — the shopper's SMS (`notifyCustomer`) or the admins'
//      new-order alert — only after the commit, un-awaited: both never
//      reject, and a provider that hangs never holds the row, delays the
//      caller or undoes the move.
//
// Not here: the Zarinpal edges (`pending_payment → paid/failed`), which
// payments/verify.ts and payments/reconcile.ts drive with their payment rows.
import * as Sentry from '@sentry/nextjs';
import { db, type Tx } from '@/db';
import { OrderDao } from '@/db/dao/OrderDao';
import { PaymentDao } from '@/db/dao/PaymentDao';
import { ReceiptDao } from '@/db/dao/ReceiptDao';
import type { PaymentReceipt } from '@/db/schema/orders';
import { formatNumber } from '@/lib/format';
import { adminMoveRefusal } from '@/lib/orders/admin-actions';
import {
  takesPaymentConfirmation,
  type OrderStage,
} from '@/lib/orders/order-stage';
import {
  isShopperCancellable,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type OrderStatus,
} from '@/lib/orders/order-status';
import {
  acceptsReceipts,
  MAX_RECEIPTS_PER_ORDER,
  RECEIPT_WAIT_MINUTES,
  RECEIPT_WAIT_MS,
} from '@/lib/orders/receipt';
import { requiresTrackingCode } from '@/lib/orders/tracking';
import {
  notifyCustomer,
  type CustomerOrderEvent,
} from '@/logic/orders/notify-customer';
import { notifyAdminsOfNewOrder } from '@/logic/orders/notify-new-order';
import {
  InvalidTransitionError,
  transitionOrder,
} from '@/logic/orders/state-machine';

/** Stored as the shopper's cancel reason: the shopper reads it, the admin sees who. */
export const SHOPPER_CANCEL_REASON = 'به درخواست خریدار لغو شد';

/** Stored as the receipt sweep's cancel reason — the shopper reads it after «دلیل:». */
export const RECEIPT_EXPIRED_REASON = `رسید پرداخت در مهلت ${formatNumber(RECEIPT_WAIT_MINUTES)} دقیقه نرسید`;

/** A command's answer, and what to send once its transaction has committed. */
type Done<R> = { result: R; after?: () => Promise<void> };

const done = <R>(result: R, after?: () => Promise<void>): Done<R> => ({
  result,
  after,
});

/**
 * Runs `body` in one transaction, then its `after` once committed. A lost
 * race — an `InvalidTransitionError` from the CAS — answers `lostRace` when
 * the command has one, and rolls back with nothing sent; any other error
 * propagates (a data-corruption throw is the 500 it is, never a benign race).
 */
const runCommand = async <R>(
  body: (tx: Tx) => Promise<Done<R>>,
  lostRace?: R,
): Promise<R> => {
  let outcome: Done<R>;
  try {
    outcome = await db.transaction(body);
  } catch (error) {
    if (lostRace !== undefined && error instanceof InvalidTransitionError) {
      return lostRace;
    }
    throw error;
  }
  if (outcome.after) void outcome.after();
  return outcome.result;
};

// ── Accept by receipt ────────────────────────────────────────────────────────

export type RecordReceiptResult =
  | { outcome: 'ok'; receipt: PaymentReceipt; accepted: boolean }
  /** No such order for this user — missing or someone else's, one answer. */
  | { outcome: 'not_found' }
  /** The order no longer takes receipts (moved on since the gate). */
  | { outcome: 'not_accepting' }
  | { outcome: 'cap_reached' };

/**
 * Record an already-stored receipt object on `userId`'s order `orderId`, under
 * the order's lock taken only if the order is theirs: re-check it still takes
 * receipts, insert under the cap, and — the first receipt of a waiting order —
 * accept it into `processing` (Benyamin, 2026-09-29). Two first receipts
 * racing queue on the lock: the first accepts, the second finds `processing`
 * and is simply kept. An acceptance tells the admins after the commit; not
 * the shopper's «تأیید شد» SMS, which waits for `confirmPayment`.
 */
export const recordReceipt = (
  orderId: string,
  userId: string,
  receipt: { objectKey: string; contentType: string; size: number },
): Promise<RecordReceiptResult> =>
  runCommand<RecordReceiptResult>(async (tx) => {
    const order = await OrderDao.lockFacts(tx, orderId, { ownerId: userId });
    if (!order) return done({ outcome: 'not_found' });
    if (!acceptsReceipts(order)) return done({ outcome: 'not_accepting' });
    const row = await ReceiptDao.insertUnderCap(
      tx,
      orderId,
      receipt,
      MAX_RECEIPTS_PER_ORDER,
    );
    if (!row) return done({ outcome: 'cap_reached' });

    const accepted = order.status === ORDER_STATUSES.AWAITING_RECEIPT;
    if (!accepted) return done({ outcome: 'ok', receipt: row, accepted });
    await transitionOrder(
      tx,
      orderId,
      ORDER_STATUSES.AWAITING_RECEIPT,
      ORDER_STATUSES.PROCESSING,
    );
    return done({ outcome: 'ok', receipt: row, accepted }, () =>
      notifyAdminsOfNewOrder(orderId),
    );
  });

// ── The admin's moves ────────────────────────────────────────────────────────

type AdminMoveResult =
  | { outcome: 'ok' }
  /** No order with that id. */
  | { outcome: 'not_found' }
  /** The target is not an admin-triggerable next state from `from`. */
  | { outcome: 'illegal'; from: OrderStatus }
  /** The order moved out of `from` before the CAS ran (lost race / stale view). */
  | { outcome: 'conflict' }
  /** A cancel with no reason. Every admin cancel says why — the shopper reads it. */
  | { outcome: 'reason_required' }
  /** A post order shipped with no tracking code. The shopper tracks it by that. */
  | { outcome: 'tracking_required' }
  /**
   * A card-to-card order shipped before the admin confirmed its transfer
   * («تأیید پرداخت»). The shopper is told their payment was confirmed before
   * they hear it shipped, never the other way round.
   */
  | { outcome: 'payment_unconfirmed' };

const OK = { outcome: 'ok' } as const;

const tell = (orderId: string, event: CustomerOrderEvent) => () =>
  notifyCustomer(orderId, event);

/**
 * Accept: a paid Zarinpal order moved on, or a waiting card-to-card one
 * accepted by hand (a receipt sent by message). Either way that is the
 * shopper's confirmation, never earlier (Benyamin, 2026-10-31). The hand
 * accept is the admin vouching for the transfer, so it confirms the payment
 * in the same transaction: the order reads «پرداختی شما تأیید شد».
 */
const acceptByHand = async (tx: Tx, orderId: string, from: OrderStatus) => {
  await transitionOrder(tx, orderId, from, ORDER_STATUSES.PROCESSING);
  if (from === ORDER_STATUSES.AWAITING_RECEIPT) {
    await PaymentDao.markCodPaid(tx, orderId);
  }
  return done<AdminMoveResult>(OK, tell(orderId, 'confirmed'));
};

/**
 * Ship, once `adminMoveRefusal` let it (a card-to-card transfer confirmed, a
 * post order's tracking code given). A post order stores its code and the
 * shopper hears it is with the post; a courier order stores none even if one
 * was sent (no parcel to track) and hears nothing.
 */
const ship = async (
  tx: Tx,
  orderId: string,
  facts: OrderStage,
  trackingCode: string | undefined,
) => {
  const byPost = requiresTrackingCode(facts.deliveryMethod);
  await transitionOrder(tx, orderId, facts.status, ORDER_STATUSES.SHIPPED, {
    trackingCode: byPost ? trackingCode : undefined,
  });
  return done<AdminMoveResult>(
    OK,
    byPost ? tell(orderId, 'shipped') : undefined,
  );
};

/** Deliver: the state machine settles a still-pending card-to-card payment. */
const deliver = async (tx: Tx, orderId: string, from: OrderStatus) => {
  await transitionOrder(tx, orderId, from, ORDER_STATUSES.DELIVERED);
  return done<AdminMoveResult>(OK);
};

/**
 * Cancel by the admin, with the reason `adminMoveRefusal` required — every
 * cancel asks for one, so a cancelled order always tells its shopper why. A
 * cancel after the confirm stays allowed (Benyamin, 2026-10-31).
 */
const cancelByAdmin = async (
  tx: Tx,
  orderId: string,
  from: OrderStatus,
  reason: string | undefined,
) => {
  await transitionOrder(tx, orderId, from, ORDER_STATUSES.CANCELLED, {
    cancellationReason: reason,
  });
  return done<AdminMoveResult>(OK);
};

/**
 * Move order `orderId` to `to` on the admin's behalf — the admin route's one
 * command, since the route names the target and the move depends on where the
 * order is. Under the order's lock: a missing order is `not_found`, then the
 * move is refused by the admin's allowed actions at the order's stage
 * (`adminMoveRefusal`, the same rule the panel's buttons are built from): a
 * target not offered is `illegal` (the gateway-owned `paid` and `failed`
 * among them: an operator never books money the gateway did not confirm),
 * shipping before «تأیید پرداخت» is `payment_unconfirmed`, a missing reason or
 * tracking code its own refusal. A move that loses its CAS is a `conflict`,
 * rolled back, with nothing sent.
 */
export const adminMoveOrder = (
  orderId: string,
  to: OrderStatus,
  { reason, trackingCode }: { reason?: string; trackingCode?: string } = {},
): Promise<AdminMoveResult> =>
  runCommand<AdminMoveResult>(
    async (tx) => {
      const facts = await OrderDao.lockFacts(tx, orderId);
      if (!facts) return done({ outcome: 'not_found' });
      const from = facts.status;
      const refusal = adminMoveRefusal(facts, to, { reason, trackingCode });
      if (refusal === 'illegal') return done({ outcome: 'illegal', from });
      if (refusal) return done({ outcome: refusal });
      switch (to) {
        case ORDER_STATUSES.PROCESSING:
          return acceptByHand(tx, orderId, from);
        case ORDER_STATUSES.SHIPPED:
          return ship(tx, orderId, facts, trackingCode);
        case ORDER_STATUSES.DELIVERED:
          return deliver(tx, orderId, from);
        case ORDER_STATUSES.CANCELLED:
          return cancelByAdmin(tx, orderId, from, reason);
        default:
          // adminActions offers no other target; a new edge gets its
          // own command here rather than a silent generic move.
          return done({ outcome: 'illegal', from });
      }
    },
    { outcome: 'conflict' },
  );

// ── Confirm payment ──────────────────────────────────────────────────────────

type ConfirmPaymentResult =
  /** Confirmed now; the shopper is being told. */
  | { outcome: 'ok' }
  /** Already confirmed — a double tap, or a second admin. Nothing sent twice. */
  | { outcome: 'already_confirmed' }
  | { outcome: 'not_found' }
  /** Not a card-to-card order in `processing`: nothing here to confirm. */
  | { outcome: 'illegal' };

/**
 * The admin's «تأیید پرداخت»: a `processing` card-to-card order's transfer
 * checked and accepted. Not a status change — the payment row flips
 * `pending → paid`, which the pages read (the stage's `isPaid`), revenue
 * counts from and shipping waits for (`payment_unconfirmed`). One still
 * waiting for its receipt is accepted by hand instead; a shipped, delivered
 * or cancelled one is past it. The shopper hears «پرداختی شما تأیید شد» once.
 */
export const confirmPayment = (
  orderId: string,
): Promise<ConfirmPaymentResult> =>
  runCommand<ConfirmPaymentResult>(async (tx) => {
    const facts = await OrderDao.lockFacts(tx, orderId);
    if (!facts) return done({ outcome: 'not_found' });
    if (!takesPaymentConfirmation(facts)) return done({ outcome: 'illegal' });
    return (await PaymentDao.markCodPaid(tx, orderId)).flipped
      ? done({ outcome: 'ok' }, tell(orderId, 'confirmed'))
      : done({ outcome: 'already_confirmed' });
  });

// ── Cancel by the shopper ────────────────────────────────────────────────────

type ShopperCancelResult =
  | { outcome: 'ok' }
  /** Missing, or someone else's — one answer. */
  | { outcome: 'not_found' }
  /** No longer open: accepted, paid, shipped, or already cancelled. */
  | { outcome: 'not_allowed' }
  /** An online payment attempt is still live on it: wait for its verify. */
  | { outcome: 'payment_pending' };

/**
 * A shopper's cancel of their own open order — the way out of checkout's
 * open-order cap, which counts exactly the orders this may cancel. Owner-
 * scoped under the lock: another shopper's order is `not_found`, never
 * forbidden.
 *
 * No cancel while an online payment is still going through: a shopper who
 * paid at the gateway and never came back would otherwise cancel an order the
 * reconcile sweep then verifies as paid. Race-free because this lock and a new
 * payment attempt's (`OrderDao.lockStatus`, payments/request.ts) conflict on
 * the order row: either the attempt commits first and this sees it, or the
 * cancel does and the attempt is refused (pinned in lifecycle's suite).
 */
export const cancelByShopper = (
  orderId: string,
  userId: string,
): Promise<ShopperCancelResult> =>
  runCommand<ShopperCancelResult>(
    async (tx) => {
      const order = await OrderDao.lockFacts(tx, orderId, { ownerId: userId });
      if (!order) return done({ outcome: 'not_found' });
      if (!isShopperCancellable(order.status)) {
        return done({ outcome: 'not_allowed' });
      }
      // A card-to-card order's own payment row stays pending until the admin
      // confirms the transfer, which an open order has not reached; only a
      // gateway attempt can still turn into money.
      const attempts = await PaymentDao.listByOrder(orderId, tx);
      if (
        attempts.some(
          (attempt) =>
            attempt.method === PAYMENT_METHODS.ZARINPAL &&
            (attempt.status === PAYMENT_STATUSES.PENDING ||
              attempt.status === PAYMENT_STATUSES.PAID),
        )
      ) {
        return done({ outcome: 'payment_pending' });
      }
      await transitionOrder(
        tx,
        orderId,
        order.status,
        ORDER_STATUSES.CANCELLED,
        { cancellationReason: SHOPPER_CANCEL_REASON },
      );
      return done({ outcome: 'ok' });
    },
    // Under the row lock the status cannot move between the read and the CAS;
    // this is the defensive answer should it ever.
    { outcome: 'not_allowed' },
  );

// ── Cancel by the receipt sweep ──────────────────────────────────────────────

/**
 * Cancel one card-to-card order still waiting for its receipt; `false` when
 * its receipt, the shopper or an admin moved it first. No lock before the
 * CAS: the CAS's UPDATE takes the order's row lock, the one a receipt upload
 * takes, so a receipt landing at the last moment and the sweep queue behind
 * each other and whichever is second finds the order already moved.
 */
const cancelBySweep = (orderId: string): Promise<boolean> =>
  runCommand(async (tx) => {
    await transitionOrder(
      tx,
      orderId,
      ORDER_STATUSES.AWAITING_RECEIPT,
      ORDER_STATUSES.CANCELLED,
      { cancellationReason: RECEIPT_EXPIRED_REASON },
    );
    return done(true);
  }, false);

/**
 * The receipt-expiry sweep: cancels every card-to-card order still waiting
 * past RECEIPT_WAIT_MS, which returns its reserved stock and frees the
 * shopper's open-order slot; returns how many. Run on the server's sweep
 * schedule (order-sweeps.ts); `now` is a parameter so the tests need no clock.
 *
 * One order per transaction, one at a time on purpose: the sweep never holds
 * more than one pool connection or one order's locks, and a run only ever
 * finds a handful. An order that fails is reported with its id and the rest
 * still expire — one bad row must not hold every other order's stock, run
 * after run. Through the site an order only waits when its screenshot failed
 * to upload, so the shopper has usually paid, and the cancelled page sends
 * them to support for the refund.
 */
export async function expireReceiptOrders(now = Date.now()): Promise<number> {
  const ids = await OrderDao.listAwaitingReceiptBefore(
    new Date(now - RECEIPT_WAIT_MS),
  );
  let expired = 0;
  for (const id of ids) {
    try {
      if (await cancelBySweep(id)) expired += 1;
    } catch (error) {
      Sentry.captureException(error, { extra: { orderId: id } });
      console.error(
        `[sweep] could not expire order ${id}; the next run retries`,
        error,
      );
    }
  }
  return expired;
}
