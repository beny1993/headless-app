// All Drizzle DB access goes through DAOs like this one. The multi-DAO
// orchestration (a transition's CAS plus its restock / COD-payment side effects)
// lives in src/logic/orders/state-machine.ts, which composes these methods.
// Never write raw SQL — the CAS below is the query builder, not a string.
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db, type Executor, type Tx } from '@/db';
import {
  orderItems,
  orders,
  payments,
  type NewOrder,
  type Order,
  type OrderItem,
  type OrderWithItems,
} from '@/db/schema/orders';
import type { DeliveryMethod } from '@/lib/orders/delivery-method';
import {
  OPEN_ORDER_STATUSES,
  ORDER_STATUSES,
  type OrderStatus,
  type PaymentMethod,
} from '@/lib/orders/order-status';
import { PAID_PAYMENT_STATUS, type OrderStage } from '@/lib/orders/order-stage';
import { ADMIN_PAGE_SIZE } from '@/lib/pagination';
import { ORDER_NO_ATTEMPTS } from '@/lib/orders/order-number';
import { pgErrorOf } from '@/db/pg-error';

/**
 * One row of a customer's order history — the summary the account orders tab
 * lists (newest first). It carries no payment rows at all, so no gateway secret
 * can reach it; the detail view (owner-scoped `getOwnedOrder`) is where a single
 * order's items and safe payment status are read.
 */
export type OrderSummaryRow = {
  id: string;
  orderNo: number;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  /** Post or courier: a shipped courier order reads as handed to the courier. */
  deliveryMethod: DeliveryMethod;
  total: number;
  createdAt: Date;
  /** Distinct line items on the order — the design's «{n} قلم». */
  itemCount: number;
  /**
   * A settled payment: what tells a confirmed `processing` order from a
   * card-to-card one whose receipt the admin has not checked yet.
   */
  isPaid: boolean;
};

/**
 * One row of the admin orders list — every order in the store (not owner-scoped),
 * with the line-item count and a paid flag. Carries no payment rows: `isPaid` is
 * a subquery boolean, so no gateway secret rides along and a multi-attempt
 * Zarinpal order does not multiply into several list rows.
 */
export type AdminOrderRow = {
  id: string;
  orderNo: number;
  /** The delivery recipient snapshot — what the admin list shows as «مشتری». */
  recipientName: string;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  /** Post or courier — the list marks a courier order, which ships differently. */
  deliveryMethod: DeliveryMethod;
  total: number;
  createdAt: Date;
  itemCount: number;
  /** Whether any payment attempt on the order has settled (`status = paid`). */
  isPaid: boolean;
  /** Whether the shopper left a note — the list flags it, the detail reads it. */
  hasCustomerNote: boolean;
};

/** One product's sales over a window — see `OrderDao.salesByProductSince`. */
export type ProductSalesRow = {
  productId: string;
  units: number;
  /** Integer Toman. */
  revenue: number;
  /** Distinct revenue orders the product was on. */
  orders: number;
};

/**
 * The order statuses that represent a booked sale — the first half of the
 * revenue definition. The second half (an actually-settled payment) is
 * `hasPaidPayment` below; an order counts as revenue only when BOTH hold, so a
 * card-to-card order is excluded until the admin, its receipt checked,
 * confirms the transfer (its payment flips then) and a paid order later `cancelled` is excluded
 * (the money is being refunded). See `revenueSummary`.
 */
const REVENUE_ORDER_STATUSES: readonly OrderStatus[] = [
  ORDER_STATUSES.PAID,
  ORDER_STATUSES.PROCESSING,
  ORDER_STATUSES.SHIPPED,
  ORDER_STATUSES.DELIVERED,
];

/**
 * A correlated `EXISTS (a settled payment for this order)`. Parameterized `sql`
 * with interpolated identifiers and a bound status value — not a raw string — so
 * it obeys the DAO's no-raw-SQL rule while expressing what a join cannot without
 * multiplying rows. Used both as the list's `isPaid` flag and as half the revenue
 * predicate. Paid is `PAID_PAYMENT_STATUS`, the one definition `orderStage`
 * reads off the payment rows too.
 *
 * Both column references go through nested fragments (`product-sql.ts`'s
 * `FAMILY_SCOPE` rule): in a select field of a query with no join, drizzle
 * renders a bare `${orders.id}` as `"id"`, which inside `from payments` binds
 * to the payment's own id — false for every order, silently.
 * `lockFacts` is such a query.
 */
const PAYMENT_OF_THIS_ORDER = sql`${payments.orderId} = ${orders.id}`;
const PAYMENT_IS_PAID = sql`${payments.status} = ${PAID_PAYMENT_STATUS}`;
const hasPaidPayment = sql<boolean>`exists (select 1 from ${payments} where ${PAYMENT_OF_THIS_ORDER} and ${PAYMENT_IS_PAID})`;

/**
 * The full revenue predicate: a booked status AND a settled payment. Exported
 * for `UserDao`'s per-customer «مجموع خرید», so the admin users list and the
 * dashboard count the same sales; nothing else may restate the rule.
 */
export const isRevenueOrder = () =>
  and(inArray(orders.status, REVENUE_ORDER_STATUSES), hasPaidPayment);

/** One line of an order at creation time — the snapshot the item will keep. */
export type OrderItemInput = {
  productId: string;
  title: string;
  sku: string;
  /** Integer Toman. */
  unitPrice: number;
  qty: number;
};

/**
 * What a caller supplies to create an order. The database owns `id`, the
 * random `order_no` and both timestamps; the caller owns every snapshot, because
 * snapshotting is the point — the order copies the price, province and code that
 * were true at checkout so no later edit can rewrite it.
 */
export type OrderInput = Omit<
  NewOrder,
  'id' | 'orderNo' | 'createdAt' | 'updatedAt'
> & { items: OrderItemInput[] };

/** The unique constraint on `orders.order_no`, as drizzle names it. */
const ORDER_NO_CONSTRAINT = 'orders_order_no_unique';

/**
 * Inserts the order row, drawing its random `order_no` again when the draw
 * clashes with an earlier order's. Each try runs in its own savepoint: a failed
 * insert aborts the transaction it ran in, and the caller's checkout
 * transaction (stock already reserved) has to survive the retry. Any other
 * failure, the idempotency key's included, is thrown as it was.
 */
const insertWithFreshOrderNo = async (
  trx: Tx,
  order: Omit<OrderInput, 'items'>,
): Promise<Order> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await trx.transaction(async (savepoint) => {
        const [created] = await savepoint
          .insert(orders)
          .values(order)
          .returning();
        return created;
      });
    } catch (error) {
      const pg = pgErrorOf(error);
      const clash =
        pg?.code === '23505' && pg.constraint === ORDER_NO_CONSTRAINT;
      if (!clash) throw error;
      if (attempt >= ORDER_NO_ATTEMPTS) {
        throw new Error(
          `order_no: ${ORDER_NO_ATTEMPTS} draws in a row were taken; widen ORDER_NO_MIN..ORDER_NO_MAX`,
          { cause: error },
        );
      }
    }
  }
};

export class OrderDao {
  /**
   * Inserts an order and its line items atomically. Pass a transaction to
   * compose this into a larger one (checkout also decrements stock and inserts
   * the payment row in the same `tx`); omit it and the two inserts run in their
   * own transaction so a standalone create can never leave an order with no
   * items. The param is `Tx`, not `Executor`: composing on the bare pool would
   * defeat the atomicity, so it cannot type-check.
   */
  static async create(
    { items, ...order }: OrderInput,
    tx?: Tx,
  ): Promise<OrderWithItems> {
    const run = async (trx: Tx): Promise<OrderWithItems> => {
      const created = await insertWithFreshOrderNo(trx, order);
      const createdItems = await trx
        .insert(orderItems)
        .values(items.map((item) => ({ ...item, orderId: created.id })))
        .returning();
      return { ...created, items: createdItems };
    };

    return tx ? run(tx) : db.transaction(run);
  }

  /** The one order matching `where`, with its snapshotted line items, or `null`. */
  private static async findOne(
    where: SQL,
    executor: Executor = db,
  ): Promise<OrderWithItems | null> {
    const [order] = await executor.select().from(orders).where(where).limit(1);
    if (!order) return null;
    return { ...order, items: await OrderDao.getItems(executor, order.id) };
  }

  /** Order display / admin read: the order with its snapshotted line items. */
  static async getById(id: string): Promise<OrderWithItems | null> {
    return OrderDao.findOne(eq(orders.id, id));
  }

  /**
   * The order a `userId` created under `idempotencyKey`, or `null`. Checkout's
   * idempotency lookup: the fast path a retry hits before doing any work, the
   * re-check under the account lock (pass checkout's `tx`), and the re-fetch
   * after a losing concurrent insert trips the partial unique index. The
   * `(user_id, idempotency_key)` pair is unique, so this returns at most one.
   */
  static async getByUserAndIdempotencyKey(
    userId: string,
    idempotencyKey: string,
    executor: Executor = db,
  ): Promise<OrderWithItems | null> {
    // `and` of two defined conditions is never undefined.
    return OrderDao.findOne(
      and(
        eq(orders.userId, userId),
        eq(orders.idempotencyKey, idempotencyKey),
      )!,
      executor,
    );
  }

  /**
   * The compare-and-set at the heart of the state machine:
   * `UPDATE orders SET status = to WHERE id = ? AND status = from RETURNING *`.
   *
   * Returns the updated row, or `null` when no row matched — which means the
   * order was not in `from` (a lost race, or a stale caller). The state machine
   * turns that `null` into an `InvalidTransitionError`. Always run inside the
   * transaction that also performs the transition's side effects, so the status
   * change and the restock / payment flip commit together or not at all.
   *
   * `cancellationReason` and `trackingCode`, when given, are written by the
   * same UPDATE — a reason or a code can never land on an order whose move
   * lost the race.
   */
  static async casStatus(
    tx: Tx,
    id: string,
    from: OrderStatus,
    to: OrderStatus,
    {
      cancellationReason,
      trackingCode,
    }: { cancellationReason?: string; trackingCode?: string } = {},
  ): Promise<Order | null> {
    const [row] = await tx
      .update(orders)
      .set({
        status: to,
        ...(cancellationReason === undefined ? {} : { cancellationReason }),
        ...(trackingCode === undefined ? {} : { trackingCode }),
      })
      .where(and(eq(orders.id, id), eq(orders.status, from)))
      .returning();
    return row ?? null;
  }

  /**
   * How many open orders `userId` currently holds — the input to checkout's
   * open-order cap. Open is `OPEN_ORDER_STATUSES`: an unpaid Zarinpal order
   * (released only by the admin-triggered reconcile sweep) and a card-to-card
   * order still waiting for its receipt (released only by an upload or an
   * admin). Both hold reserved stock with nothing on a clock to free it.
   */
  static async countOpenForUser(
    userId: string,
    executor: Executor = db,
  ): Promise<number> {
    return executor.$count(
      orders,
      and(
        eq(orders.userId, userId),
        inArray(orders.status, OPEN_ORDER_STATUSES),
      ),
    );
  }

  /**
   * How many orders `userId` created since `since` — the input to checkout's
   * rolling creation cap.
   *
   * No status filter, deliberately: a cancelled or failed order still cost the
   * shop a row, a stock movement and an SMS to every admin, so letting it stop
   * counting would hand an attacker a reset button (create to the cap, cancel
   * everything, go again). Only the clock lets the count fall.
   */
  static async countCreatedSince(
    userId: string,
    since: Date,
    executor: Executor = db,
  ): Promise<number> {
    return executor.$count(
      orders,
      and(eq(orders.userId, userId), gte(orders.createdAt, since)),
    );
  }

  /**
   * The current status of one order, read inside the caller's transaction. The
   * Zarinpal verify path uses it after a lost `pending_payment → paid` CAS to
   * decide *why* the order moved on — already `paid` (idempotent replay) versus
   * `failed`/`cancelled` (money taken for an order that expired → manual refund).
   * Takes a `Tx` so that read sees the same committed state the failed CAS did.
   */
  static async getStatus(tx: Tx, id: string): Promise<OrderStatus | null> {
    const [row] = await tx
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, id))
      .limit(1);
    return row?.status ?? null;
  }

  /**
   * What every order-lifecycle command decides on, read under the order's row
   * lock (`src/logic/orders/lifecycle.ts`): the status; how it travels — a
   * post order needs a tracking code to ship, a courier one does not; how it
   * is paid; and whether a payment is settled — a card-to-card order ships
   * only once the admin has confirmed its transfer. `null` for no such order,
   * and, given `ownerId`, for someone else's: the lock is then taken only on
   * the caller's own order.
   *
   * `no key update`: nothing here changes the key, so rows that merely
   * reference the order are not held up. It still queues behind any other
   * row lock on the order — two receipt uploads, a confirm and a ship, a
   * shopper's cancel and a payment attempt's `lockStatus` (`for update`) —
   * so none of them acts on a stale read.
   */
  static async lockFacts(
    tx: Tx,
    id: string,
    { ownerId }: { ownerId?: string } = {},
  ): Promise<OrderStage | null> {
    const [row] = await tx
      .select({
        status: orders.status,
        deliveryMethod: orders.deliveryMethod,
        paymentMethod: orders.paymentMethod,
        isPaid: hasPaidPayment,
      })
      .from(orders)
      .where(
        ownerId === undefined
          ? eq(orders.id, id)
          : and(eq(orders.id, id), eq(orders.userId, ownerId)),
      )
      .for('no key update');
    return row ?? null;
  }

  /** Serialize payment-attempt insertion and expiry on their shared order row. */
  static async lockStatus(tx: Tx, id: string): Promise<OrderStatus | null> {
    const [row] = await tx
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, id))
      .for('update');
    return row?.status ?? null;
  }

  /**
   * Every `pending_payment` order created before `cutoff` — the reconcile job's
   * pass-2 expiry worklist. The reserved stock of these orders has no release
   * path until they are transitioned to `failed` (which restocks), so this is the
   * query that finds the abandoned ones. The caller still checks each order for a
   * live (pending/paid) payment before expiring it.
   */
  static async listExpiredPendingPayment(cutoff: Date): Promise<Order[]> {
    return db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.status, ORDER_STATUSES.PENDING_PAYMENT),
          lt(orders.createdAt, cutoff),
        ),
      );
  }

  /**
   * The id of `userId`'s latest order still waiting for its receipt — the one
   * `/checkout` resumes after a reload. Owner-scoped by the session's user id.
   */
  static async latestAwaitingReceiptId(userId: string): Promise<string | null> {
    const [row] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.userId, userId),
          eq(orders.status, ORDER_STATUSES.AWAITING_RECEIPT),
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * The ids of the card-to-card orders created before `cutoff` still waiting
   * for their receipt — the receipt-expiry sweep's worklist. The sweep's CAS
   * re-checks each one, so a receipt that lands in between wins.
   */
  static async listAwaitingReceiptBefore(cutoff: Date): Promise<string[]> {
    const rows = await db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.status, ORDER_STATUSES.AWAITING_RECEIPT),
          lt(orders.createdAt, cutoff),
        ),
      );
    return rows.map((row) => row.id);
  }

  /**
   * A customer's order history: their orders, newest first, each with its line-
   * item count — one grouped query, no N+1. Owner-scoped by `userId` from the
   * session (never the URL). `groupBy(orders.id)` is sound because `id` is the PK,
   * so every selected order column is functionally dependent on it.
   */
  static async listByUser(userId: string): Promise<OrderSummaryRow[]> {
    return db
      .select({
        id: orders.id,
        orderNo: orders.orderNo,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        deliveryMethod: orders.deliveryMethod,
        total: orders.total,
        createdAt: orders.createdAt,
        itemCount: count(orderItems.id),
        isPaid: hasPaidPayment,
      })
      .from(orders)
      .leftJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(eq(orders.userId, userId))
      .groupBy(orders.id)
      .orderBy(desc(orders.createdAt), desc(orders.orderNo));
  }

  /** An order's line items, oldest first. Used for display and for restock. */
  static async getItems(
    executor: Executor,
    orderId: string,
  ): Promise<OrderItem[]> {
    return executor
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.createdAt), asc(orderItems.id));
  }

  /**
   * Which of `ids` any order line names — in any order, of any status, since
   * `order_items.product_id` restricts either way. What keeps a product from
   * the admin's hard delete; one query for a whole page of the admin list.
   */
  static async orderedProductIds(
    executor: Executor,
    ids: readonly string[],
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await executor
      .selectDistinct({ productId: orderItems.productId })
      .from(orderItems)
      .where(inArray(orderItems.productId, [...ids]));
    return new Set(rows.map((row) => row.productId));
  }

  /**
   * One page of the admin orders list: every order in the store, newest first,
   * each with its line-item count and a settled-payment flag, optionally filtered
   * to one status, plus the size of that whole set for the pager. Store-wide by
   * design — unlike `listByUser`, it is not owner-scoped, because the admin can
   * and must see everyone's orders; the `requireAdmin` guard on the page is what
   * authorizes it. `groupBy(orders.id)` is sound (the PK), so `isPaid` (a
   * per-order correlated subquery) and every order column are functionally
   * dependent on the group key. The count reads `orders` alone: joining the items
   * would not change how many orders there are.
   */
  static async pageForAdmin({
    status,
    page = 1,
    limit = ADMIN_PAGE_SIZE,
  }: {
    status?: OrderStatus;
    /** One-based. */
    page?: number;
    limit?: number;
  } = {}): Promise<{ items: AdminOrderRow[]; total: number }> {
    const where = status ? eq(orders.status, status) : undefined;
    const pageQuery = db
      .select({
        id: orders.id,
        orderNo: orders.orderNo,
        recipientName: orders.recipientName,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        deliveryMethod: orders.deliveryMethod,
        total: orders.total,
        createdAt: orders.createdAt,
        itemCount: count(orderItems.id),
        isPaid: hasPaidPayment,
        hasCustomerNote: isNotNull(orders.customerNote).mapWith(Boolean),
      })
      .from(orders)
      .leftJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(where)
      .groupBy(orders.id)
      .orderBy(desc(orders.createdAt), desc(orders.orderNo))
      .limit(limit)
      .offset((page - 1) * limit);

    const [items, total] = await Promise.all([
      pageQuery,
      db.$count(orders, where),
    ]);
    return { items, total };
  }

  /**
   * The dashboard's all-time revenue and order count: `sum(total)` and `count`
   * over the revenue set (a booked status AND a settled payment). `sum` of a
   * `bigint` comes back as a numeric string; `Number` is exact here because a
   * store's grand total in integer Toman stays far below 2^53.
   * ponytail: if a store's lifetime revenue ever approaches 2^53 Toman
   * (~9e15 ≈ 9 quadrillion), sum in `bigint`; nothing here is close.
   */
  static async revenueSummary(): Promise<{
    revenue: number;
    orderCount: number;
  }> {
    const [row] = await db
      .select({
        revenue: sql<string>`coalesce(sum(${orders.total}), 0)`,
        orderCount: count(),
      })
      .from(orders)
      .where(isRevenueOrder());
    return { revenue: Number(row.revenue), orderCount: row.orderCount };
  }

  /**
   * Every revenue order created on or after `cutoff`, as `{ createdAt, total }` —
   * the raw rows the dashboard buckets by Jalali month in JS (Postgres has no
   * Persian calendar). The window is bounded by the caller's cutoff so this never
   * scans the whole table.
   */
  static async revenueOrdersSince(
    cutoff: Date,
  ): Promise<{ createdAt: Date; total: number }[]> {
    return db
      .select({ createdAt: orders.createdAt, total: orders.total })
      .from(orders)
      .where(and(isRevenueOrder(), gte(orders.createdAt, cutoff)));
  }

  /**
   * Units, revenue and order count per product over the revenue orders created
   * on or after `cutoff` — the «فروش» half of the admin insights page. Revenue
   * is `sum(qty × unit_price)` from the line snapshots, integer Toman, so a
   * later re-price never rewrites a past window; the order's shipping fee and
   * discount are not a product's and stay out. `orders` counts distinct
   * orders, the numerator of the page's conversion rate. The window is the
   * order's creation, as on the dashboard: an order placed before `cutoff`
   * and paid after it stays out.
   */
  static async salesByProductSince(cutoff: Date): Promise<ProductSalesRow[]> {
    const rows = await db
      .select({
        productId: orderItems.productId,
        units: sql<string>`sum(${orderItems.qty})`,
        revenue: sql<string>`sum(${orderItems.qty} * ${orderItems.unitPrice})`,
        orders: sql<number>`count(distinct ${orderItems.orderId})::int`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(isRevenueOrder(), gte(orders.createdAt, cutoff)))
      .groupBy(orderItems.productId);
    return rows.map((row) => ({
      productId: row.productId,
      units: Number(row.units),
      revenue: Number(row.revenue),
      orders: row.orders,
    }));
  }

  /** How many orders are in one status — the dashboard's «awaiting action» tile. */
  static async countByStatus(status: OrderStatus): Promise<number> {
    return db.$count(orders, eq(orders.status, status));
  }
}
