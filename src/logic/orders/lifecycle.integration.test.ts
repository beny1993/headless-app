// The order lifecycle's commands against a live Postgres — one fixture setup
// for every command. What needs the real database: the row locks (and which
// lock waits for which), the CAS each move rides on, the payment flips, the
// restock, and that the shopper's SMS goes out once, after the commit, and
// never for a move that lost its race. The exhaustive legal/illegal edge matrix
// is the state machine's (state-machine.integration.test.ts) and the admin
// endpoint's (admin-orders.integration.test.ts); the receipt command is
// receipts.integration.test.ts, beside the storage it writes first.
//
// Needs a live database — see src/db/test-db.ts.
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orders } from '@/db/schema/orders';
import { products } from '@/db/schema/catalog';
import {
  OPEN_ORDER_STATUSES,
  ORDER_STATUS_VALUES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type OrderStatus,
  type PaymentMethod,
} from '@/lib/orders/order-status';
import {
  DELIVERY_METHODS,
  type DeliveryMethod,
} from '@/lib/orders/delivery-method';
import { RECEIPT_WAIT_MS } from '@/lib/orders/receipt';
import { databaseReachable, importWithDb, testDb } from '@/db/test-db';
import { holdRowLock, OrderFixtures } from '@/db/order-test-fixtures';

// The shopper's SMS is a recorder here: which event each move tells, if any.
// What the SMS says is notify-customer.test.ts.
const mocks = vi.hoisted(() => ({
  notifyCustomer: vi.fn(),
  captureException: vi.fn(),
}));
vi.mock('@/logic/orders/notify-customer', () => ({
  notifyCustomer: mocks.notifyCustomer,
}));
vi.mock('@sentry/nextjs', () => ({ captureException: mocks.captureException }));

const {
  adminMoveOrder,
  confirmPayment,
  cancelByShopper,
  expireReceiptOrders,
  SHOPPER_CANCEL_REASON,
  RECEIPT_EXPIRED_REASON,
} = await importWithDb(() => import('@/logic/orders/lifecycle'));
const { OrderDao } = await importWithDb(() => import('@/db/dao/OrderDao'));
const { PaymentDao } = await importWithDb(() => import('@/db/dao/PaymentDao'));
const { UserDao } = await importWithDb(() => import('@/db/dao/UserDao'));

const STOCK = 10;
const QTY = 2;
const TRACKING = '123456789012345678901234';

describe.skipIf(!databaseReachable)('order lifecycle', () => {
  const fx = new OrderFixtures();
  afterEach(() => fx.cleanup());

  /**
   * An order of QTY units of one product holding STOCK. `payment`: the
   * order's one payment row — a card-to-card row `pending` or `paid`, a
   * Zarinpal row `paid` — or none.
   */
  const placed = async (
    status: OrderStatus,
    {
      method = PAYMENT_METHODS.COD,
      delivery = DELIVERY_METHODS.POST,
      payment,
    }: {
      method?: PaymentMethod;
      delivery?: DeliveryMethod;
      payment?: 'pending' | 'paid';
    } = {},
  ) => {
    const user = await fx.user();
    const product = await fx.product(await fx.category(), { stock: STOCK });
    const order = await OrderDao.create(
      fx.buildOrder(user, [{ product, qty: QTY }], {
        status,
        paymentMethod: method,
        deliveryMethod: delivery,
      }),
    );
    fx.remember(order.id);
    if (payment) {
      await PaymentDao.create({
        orderId: order.id,
        method,
        amount: order.total,
        ...(payment === 'paid' && {
          status: PAYMENT_STATUSES.PAID,
          paidAt: new Date(),
        }),
        ...(method === PAYMENT_METHODS.ZARINPAL && {
          authority: `A-test-${crypto.randomUUID()}`,
        }),
      });
    }
    return { user, product, order };
  };
  const zarinpal = (status: OrderStatus) =>
    placed(status, { method: PAYMENT_METHODS.ZARINPAL });

  const rowOf = async (id: string) => {
    const [row] = await testDb
      .select({
        status: orders.status,
        reason: orders.cancellationReason,
        code: orders.trackingCode,
      })
      .from(orders)
      .where(eq(orders.id, id))
      .limit(1);
    return row;
  };
  const statusOf = async (id: string) => (await rowOf(id)).status;
  const stockOf = async (productId: string) => {
    const [row] = await testDb
      .select({ stock: products.stock })
      .from(products)
      .where(eq(products.id, productId));
    return row.stock;
  };
  const paymentOf = async (orderId: string) =>
    (await PaymentDao.listByOrder(orderId, testDb))[0];

  describe('adminMoveOrder', () => {
    it('performs a legal admin transition and reports ok', async () => {
      const { order } = await zarinpal(ORDER_STATUSES.PAID);
      const result = await adminMoveOrder(order.id, ORDER_STATUSES.PROCESSING);
      expect(result.outcome).toBe('ok');
      expect(await statusOf(order.id)).toBe(ORDER_STATUSES.PROCESSING);
    });

    it('reports not_found for an id no order has', async () => {
      const result = await adminMoveOrder(
        crypto.randomUUID(),
        ORDER_STATUSES.PROCESSING,
      );
      expect(result.outcome).toBe('not_found');
    });

    it('refuses the gateway-owned targets — an admin cannot fake paid or failed', async () => {
      const { order } = await zarinpal(ORDER_STATUSES.PENDING_PAYMENT);
      // Both are legal *machine* edges from pending_payment, but the gateway
      // owns them, so the admin path rejects them without touching the row.
      for (const to of [ORDER_STATUSES.PAID, ORDER_STATUSES.FAILED]) {
        const result = await adminMoveOrder(order.id, to);
        expect(result).toEqual({
          outcome: 'illegal',
          from: ORDER_STATUSES.PENDING_PAYMENT,
        });
      }
      expect(await statusOf(order.id)).toBe(ORDER_STATUSES.PENDING_PAYMENT);
    });

    it('reports illegal for a wrong edge from the current status', async () => {
      const { order } = await zarinpal(ORDER_STATUSES.SHIPPED);
      const result = await adminMoveOrder(order.id, ORDER_STATUSES.PROCESSING);
      expect(result.outcome).toBe('illegal');
      expect(await statusOf(order.id)).toBe(ORDER_STATUSES.SHIPPED);
    });

    it('lets only one of two concurrent transitions win; the loser never applies', async () => {
      // shipped -> delivered is the one edge out of shipped, so the loser
      // cannot succeed-anyway: it is either a lost CAS (conflict) or reads the
      // terminal delivered (illegal). Never a second apply.
      const { order } = await zarinpal(ORDER_STATUSES.SHIPPED);

      const [a, b] = await Promise.all([
        adminMoveOrder(order.id, ORDER_STATUSES.DELIVERED),
        adminMoveOrder(order.id, ORDER_STATUSES.DELIVERED),
      ]);

      const outcomes = [a.outcome, b.outcome];
      expect(outcomes.filter((o) => o === 'ok')).toHaveLength(1);
      const loser = outcomes.find((o) => o !== 'ok');
      expect(['conflict', 'illegal']).toContain(loser);
      expect(await statusOf(order.id)).toBe(ORDER_STATUSES.DELIVERED);
    });

    describe('a reason for every cancel', () => {
      // Every state a cancel can leave, each with the method that reaches it:
      // one rule for all of them, so a cancelled order always tells its
      // shopper why.
      it.each([
        [ORDER_STATUSES.AWAITING_RECEIPT, PAYMENT_METHODS.COD],
        [ORDER_STATUSES.PROCESSING, PAYMENT_METHODS.COD],
        [ORDER_STATUSES.PAID, PAYMENT_METHODS.ZARINPAL],
        [ORDER_STATUSES.PENDING_PAYMENT, PAYMENT_METHODS.ZARINPAL],
      ] as const)(
        'refuses to cancel a %s (%s) order without one, touching nothing',
        async (from, method) => {
          const { order, product } = await placed(from, { method });

          const result = await adminMoveOrder(
            order.id,
            ORDER_STATUSES.CANCELLED,
          );

          expect(result).toEqual({ outcome: 'reason_required' });
          expect(await rowOf(order.id)).toMatchObject({
            status: from,
            reason: null,
          });
          expect(await stockOf(product.id)).toBe(STOCK);
        },
      );

      it.each([ORDER_STATUSES.AWAITING_RECEIPT, ORDER_STATUSES.PROCESSING])(
        'cancels a card-to-card order from %s with its reason, stock back',
        async (from) => {
          const { order, product } = await placed(from);

          const result = await adminMoveOrder(
            order.id,
            ORDER_STATUSES.CANCELLED,
            { reason: 'رسید با مبلغ سفارش نمی‌خواند' },
          );

          expect(result.outcome).toBe('ok');
          expect(await rowOf(order.id)).toMatchObject({
            status: ORDER_STATUSES.CANCELLED,
            reason: 'رسید با مبلغ سفارش نمی‌خواند',
          });
          expect(await stockOf(product.id)).toBe(STOCK + QTY);
        },
      );

      it('accepts a waiting order by hand with no reason at all', async () => {
        // A receipt that came by DM: the admin moves it on, nothing to explain.
        const { order } = await placed(ORDER_STATUSES.AWAITING_RECEIPT, {
          payment: 'pending',
        });

        const result = await adminMoveOrder(
          order.id,
          ORDER_STATUSES.PROCESSING,
        );

        expect(result.outcome).toBe('ok');
        expect(await rowOf(order.id)).toMatchObject({
          status: ORDER_STATUSES.PROCESSING,
          reason: null,
        });
      });

      it('keeps an unknown order not_found even without a reason', async () => {
        // Existence is checked before the reason: a missing order is a 404,
        // not a request to fill in a field.
        const result = await adminMoveOrder(
          crypto.randomUUID(),
          ORDER_STATUSES.CANCELLED,
        );
        expect(result.outcome).toBe('not_found');
      });
    });

    describe('the post tracking code, and what the shopper is told', () => {
      it('refuses to ship a post order without a code, touching nothing and telling no one', async () => {
        const { order } = await zarinpal(ORDER_STATUSES.PROCESSING);

        const result = await adminMoveOrder(order.id, ORDER_STATUSES.SHIPPED);

        expect(result).toEqual({ outcome: 'tracking_required' });
        expect(await statusOf(order.id)).toBe(ORDER_STATUSES.PROCESSING);
        expect(mocks.notifyCustomer).not.toHaveBeenCalled();
      });

      it('ships a post order with its code, then tells the shopper it is with the post', async () => {
        const { order } = await zarinpal(ORDER_STATUSES.PROCESSING);

        const result = await adminMoveOrder(order.id, ORDER_STATUSES.SHIPPED, {
          trackingCode: TRACKING,
        });

        expect(result.outcome).toBe('ok');
        expect((await rowOf(order.id)).code).toBe(TRACKING);
        expect(mocks.notifyCustomer).toHaveBeenCalledTimes(1);
        expect(mocks.notifyCustomer).toHaveBeenCalledWith(order.id, 'shipped');
      });

      it('ships a courier order with no code and no «post» SMS', async () => {
        const { order } = await placed(ORDER_STATUSES.PROCESSING, {
          method: PAYMENT_METHODS.ZARINPAL,
          delivery: DELIVERY_METHODS.COURIER,
        });

        const result = await adminMoveOrder(order.id, ORDER_STATUSES.SHIPPED, {
          trackingCode: TRACKING,
        });

        expect(result.outcome).toBe('ok');
        expect((await rowOf(order.id)).code).toBeNull();
        expect(mocks.notifyCustomer).not.toHaveBeenCalled();
      });

      it('accepting a waiting order by hand confirms its payment and tells the shopper', async () => {
        const { order } = await placed(ORDER_STATUSES.AWAITING_RECEIPT, {
          payment: 'pending',
        });

        await adminMoveOrder(order.id, ORDER_STATUSES.PROCESSING);

        expect((await paymentOf(order.id)).status).toBe(PAYMENT_STATUSES.PAID);
        expect(mocks.notifyCustomer).toHaveBeenCalledTimes(1);
        expect(mocks.notifyCustomer).toHaveBeenCalledWith(
          order.id,
          'confirmed',
        );
      });

      it('confirms to the shopper a paid Zarinpal order only when the admin accepts it', async () => {
        const { order } = await zarinpal(ORDER_STATUSES.PAID);

        await adminMoveOrder(order.id, ORDER_STATUSES.PROCESSING);

        expect(mocks.notifyCustomer).toHaveBeenCalledTimes(1);
        expect(mocks.notifyCustomer).toHaveBeenCalledWith(
          order.id,
          'confirmed',
        );
      });

      it('refuses to ship a card-to-card order before its payment is confirmed', async () => {
        const { order } = await placed(ORDER_STATUSES.PROCESSING, {
          payment: 'pending',
        });

        const result = await adminMoveOrder(order.id, ORDER_STATUSES.SHIPPED, {
          trackingCode: TRACKING,
        });

        expect(result).toEqual({ outcome: 'payment_unconfirmed' });
        expect(await statusOf(order.id)).toBe(ORDER_STATUSES.PROCESSING);
        expect((await paymentOf(order.id)).status).toBe(
          PAYMENT_STATUSES.PENDING,
        );
        expect(mocks.notifyCustomer).not.toHaveBeenCalled();
      });

      it('tells an unconfirmed post order sent with no code its real refusal, not to add a code', async () => {
        const { order } = await placed(ORDER_STATUSES.PROCESSING, {
          payment: 'pending',
        });
        expect(await adminMoveOrder(order.id, ORDER_STATUSES.SHIPPED)).toEqual({
          outcome: 'payment_unconfirmed',
        });
      });

      it('ships a card-to-card order once its payment is confirmed', async () => {
        const { order } = await placed(ORDER_STATUSES.PROCESSING, {
          payment: 'paid',
        });

        const result = await adminMoveOrder(order.id, ORDER_STATUSES.SHIPPED, {
          trackingCode: TRACKING,
        });

        expect(result.outcome).toBe('ok');
        expect(mocks.notifyCustomer).toHaveBeenCalledWith(order.id, 'shipped');
      });

      it('still lets an unconfirmed card-to-card order be cancelled', async () => {
        const { order } = await placed(ORDER_STATUSES.PROCESSING, {
          payment: 'pending',
        });
        const result = await adminMoveOrder(
          order.id,
          ORDER_STATUSES.CANCELLED,
          {
            reason: 'رسید معتبر نبود',
          },
        );
        expect(result.outcome).toBe('ok');
      });

      it.each([
        [ORDER_STATUSES.SHIPPED, ORDER_STATUSES.DELIVERED, {}],
        [
          ORDER_STATUSES.PROCESSING,
          ORDER_STATUSES.CANCELLED,
          { reason: 'ناموجود' },
        ],
      ] as const)(
        'tells the shopper nothing by SMS for %s → %s',
        async (from, to, extra) => {
          const { order } = await zarinpal(from);
          expect((await adminMoveOrder(order.id, to, extra)).outcome).toBe(
            'ok',
          );
          expect(mocks.notifyCustomer).not.toHaveBeenCalled();
        },
      );

      it('tells no one when the move loses its race', async () => {
        const { order } = await zarinpal(ORDER_STATUSES.PROCESSING);
        const [a, b] = await Promise.all([
          adminMoveOrder(order.id, ORDER_STATUSES.SHIPPED, {
            trackingCode: '1111111111111111',
          }),
          adminMoveOrder(order.id, ORDER_STATUSES.SHIPPED, {
            trackingCode: '2222222222222222',
          }),
        ]);
        expect([a.outcome, b.outcome].filter((o) => o === 'ok')).toHaveLength(
          1,
        );
        expect(mocks.notifyCustomer).toHaveBeenCalledTimes(1);
        // The code stored is the winner's, never the loser's.
        const winner =
          a.outcome === 'ok' ? '1111111111111111' : '2222222222222222';
        expect((await rowOf(order.id)).code).toBe(winner);
      });
    });
  });

  describe('confirmPayment', () => {
    it('flips a processing card-to-card payment to paid and tells the shopper once', async () => {
      const { order } = await placed(ORDER_STATUSES.PROCESSING, {
        payment: 'pending',
      });

      expect(await confirmPayment(order.id)).toEqual({ outcome: 'ok' });

      const payment = await paymentOf(order.id);
      expect(payment.status).toBe(PAYMENT_STATUSES.PAID);
      expect(payment.paidAt).toBeInstanceOf(Date);
      expect(mocks.notifyCustomer).toHaveBeenCalledTimes(1);
      expect(mocks.notifyCustomer).toHaveBeenCalledWith(order.id, 'confirmed');
    });

    it('is idempotent: a second confirm changes nothing and sends nothing', async () => {
      const { order } = await placed(ORDER_STATUSES.PROCESSING, {
        payment: 'pending',
      });
      await confirmPayment(order.id);
      const paidAt = (await paymentOf(order.id)).paidAt;

      expect(await confirmPayment(order.id)).toEqual({
        outcome: 'already_confirmed',
      });
      expect((await paymentOf(order.id)).paidAt).toEqual(paidAt);
      expect(mocks.notifyCustomer).toHaveBeenCalledTimes(1);
    });

    it('two concurrent confirms tell the shopper once', async () => {
      const { order } = await placed(ORDER_STATUSES.PROCESSING, {
        payment: 'pending',
      });
      const results = await Promise.all([
        confirmPayment(order.id),
        confirmPayment(order.id),
      ]);
      expect(results.map((r) => r.outcome).sort()).toEqual([
        'already_confirmed',
        'ok',
      ]);
      expect(mocks.notifyCustomer).toHaveBeenCalledTimes(1);
    });

    it.each([
      ORDER_STATUSES.AWAITING_RECEIPT,
      ORDER_STATUSES.SHIPPED,
      ORDER_STATUSES.DELIVERED,
      ORDER_STATUSES.CANCELLED,
    ])(
      'refuses a card-to-card order in %s, leaving its payment',
      async (status) => {
        const { order } = await placed(status, { payment: 'pending' });
        expect(await confirmPayment(order.id)).toEqual({ outcome: 'illegal' });
        expect((await paymentOf(order.id)).status).toBe(
          PAYMENT_STATUSES.PENDING,
        );
        expect(mocks.notifyCustomer).not.toHaveBeenCalled();
      },
    );

    it('refuses a Zarinpal order — the gateway confirmed it', async () => {
      const { order } = await placed(ORDER_STATUSES.PROCESSING, {
        method: PAYMENT_METHODS.ZARINPAL,
        payment: 'paid',
      });
      expect(await confirmPayment(order.id)).toEqual({ outcome: 'illegal' });
      expect(mocks.notifyCustomer).not.toHaveBeenCalled();
    });

    it('throws, rather than answer confirmed, for a card-to-card order with no payment row', async () => {
      const { order } = await placed(ORDER_STATUSES.PROCESSING);

      await expect(confirmPayment(order.id)).rejects.toThrow(
        /no pending or paid COD payment/,
      );
      expect(mocks.notifyCustomer).not.toHaveBeenCalled();
    });

    it('reports not_found for an id no order has', async () => {
      expect(await confirmPayment(crypto.randomUUID())).toEqual({
        outcome: 'not_found',
      });
    });

    it('a confirm after a cancel never pays a cancelled order', async () => {
      const { order } = await placed(ORDER_STATUSES.PROCESSING, {
        payment: 'pending',
      });
      await adminMoveOrder(order.id, ORDER_STATUSES.CANCELLED, {
        reason: 'رسید معتبر نبود',
      });

      expect(await confirmPayment(order.id)).toEqual({ outcome: 'illegal' });
      expect((await paymentOf(order.id)).status).toBe(PAYMENT_STATUSES.PENDING);
    });

    it('a confirm racing a cancel leaves no paid payment on a cancelled order unless it won first', async () => {
      const { order } = await placed(ORDER_STATUSES.PROCESSING, {
        payment: 'pending',
      });
      const [, confirm] = await Promise.all([
        adminMoveOrder(order.id, ORDER_STATUSES.CANCELLED, {
          reason: 'رسید معتبر نبود',
        }),
        confirmPayment(order.id),
      ]);
      expect((await paymentOf(order.id)).status).toBe(
        confirm.outcome === 'ok'
          ? PAYMENT_STATUSES.PAID
          : PAYMENT_STATUSES.PENDING,
      );
    });

    it('counts the order as the customer’s spend only once confirmed', async () => {
      const { order, user } = await placed(ORDER_STATUSES.PROCESSING, {
        payment: 'pending',
      });
      const spentOf = async () =>
        (await UserDao.findForAdmin(user.id))?.totalSpent ?? 0;

      expect(await spentOf()).toBe(0);
      await confirmPayment(order.id);
      expect(await spentOf()).toBe(order.total);
    });
  });

  describe('cancelByShopper', () => {
    /** An open order as checkout leaves it, paid the way its status says. */
    const open = (status: OrderStatus) =>
      placed(status, {
        method:
          status === ORDER_STATUSES.PENDING_PAYMENT
            ? PAYMENT_METHODS.ZARINPAL
            : PAYMENT_METHODS.COD,
      });

    it.each(OPEN_ORDER_STATUSES)(
      'cancels the shopper’s own %s order, returns its stock and says why',
      async (status) => {
        const { user, product, order } = await open(status);

        expect(await cancelByShopper(order.id, user.id)).toEqual({
          outcome: 'ok',
        });

        expect(await rowOf(order.id)).toMatchObject({
          status: ORDER_STATUSES.CANCELLED,
          reason: SHOPPER_CANCEL_REASON,
        });
        expect(await stockOf(product.id)).toBe(STOCK + QTY);
      },
    );

    it('answers not found for another shopper’s order, and leaves it be (IDOR)', async () => {
      const { product, order } = await open(ORDER_STATUSES.AWAITING_RECEIPT);
      const stranger = await fx.user();

      expect(await cancelByShopper(order.id, stranger.id)).toEqual({
        outcome: 'not_found',
      });
      expect(await statusOf(order.id)).toBe(ORDER_STATUSES.AWAITING_RECEIPT);
      expect(await stockOf(product.id)).toBe(STOCK);
    });

    it('answers not found for an order that does not exist', async () => {
      const user = await fx.user();
      expect(await cancelByShopper(crypto.randomUUID(), user.id)).toEqual({
        outcome: 'not_found',
      });
    });

    it.each(
      ORDER_STATUS_VALUES.filter(
        (status) => !OPEN_ORDER_STATUSES.includes(status),
      ),
    )(
      'refuses a %s order, which has left the shopper’s hands',
      async (status) => {
        const { user, product, order } = await open(status);

        expect(await cancelByShopper(order.id, user.id)).toEqual({
          outcome: 'not_allowed',
        });
        expect(await statusOf(order.id)).toBe(status);
        expect(await stockOf(product.id)).toBe(STOCK);
      },
    );

    it('cancels once when two cancels race, returning the stock once', async () => {
      const { user, product, order } = await open(
        ORDER_STATUSES.AWAITING_RECEIPT,
      );

      const outcomes = await Promise.all([
        cancelByShopper(order.id, user.id),
        cancelByShopper(order.id, user.id),
      ]);

      expect(outcomes.map((o) => o.outcome).sort()).toEqual([
        'not_allowed',
        'ok',
      ]);
      expect(await stockOf(product.id)).toBe(STOCK + QTY);
    });

    it('refuses while an online payment is still going through, and moves nothing', async () => {
      // The shopper may have paid at the gateway without coming back: a
      // cancel now would leave money taken on a cancelled order.
      const { user, product, order } = await placed(
        ORDER_STATUSES.PENDING_PAYMENT,
        { method: PAYMENT_METHODS.ZARINPAL, payment: 'pending' },
      );

      expect(await cancelByShopper(order.id, user.id)).toEqual({
        outcome: 'payment_pending',
      });
      expect(await statusOf(order.id)).toBe(ORDER_STATUSES.PENDING_PAYMENT);
      expect(await stockOf(product.id)).toBe(STOCK);
    });

    it('still cancels a card-to-card order, whose own payment row waits until delivery', async () => {
      const { user, order } = await placed(ORDER_STATUSES.AWAITING_RECEIPT, {
        payment: 'pending',
      });

      expect(await cancelByShopper(order.id, user.id)).toEqual({
        outcome: 'ok',
      });
    });

    it('waits behind a payment attempt taking the order row, then refuses on the attempt it waited for', async () => {
      // The serialization the payment_pending guard relies on: payments/
      // request.ts inserts an attempt under `OrderDao.lockStatus` (`for
      // update`), the cancel reads under `lockFacts` (`for no key update`),
      // and the two conflict. Without either lock the cancel reads no attempt
      // (the insert is not committed yet) and cancels an order whose payment
      // is about to go through.
      const { user, product, order } = await zarinpal(
        ORDER_STATUSES.PENDING_PAYMENT,
      );
      const attempt = await holdRowLock(async (tx) => {
        await OrderDao.lockStatus(tx, order.id);
        await PaymentDao.create(
          {
            orderId: order.id,
            method: PAYMENT_METHODS.ZARINPAL,
            status: PAYMENT_STATUSES.PENDING,
            amount: order.total,
            authority: `A-test-${crypto.randomUUID()}`,
          },
          tx,
        );
      });
      let cancel: ReturnType<typeof cancelByShopper> | undefined;
      try {
        cancel = cancelByShopper(order.id, user.id);
        let settled = false;
        void cancel.finally(() => (settled = true));
        await vi.waitFor(
          async () => {
            expect(settled, 'the cancel ran without waiting').toBe(false);
            expect(await attempt.blockedBehind()).toBe(1);
          },
          { timeout: 2_000, interval: 20 },
        );
      } finally {
        await attempt.release();
      }

      expect(await cancel).toEqual({ outcome: 'payment_pending' });
      expect(await statusOf(order.id)).toBe(ORDER_STATUSES.PENDING_PAYMENT);
      expect(await stockOf(product.id)).toBe(STOCK);
    });
  });

  // The worklist is narrowed to this suite's own orders: the dev database is
  // shared, and a clock pushed past the wait would cancel everyone's.
  describe('expireReceiptOrders', () => {
    beforeEach(() => {
      const real = OrderDao.listAwaitingReceiptBefore.bind(OrderDao);
      vi.spyOn(OrderDao, 'listAwaitingReceiptBefore').mockImplementation(
        async (cutoff) =>
          (await real(cutoff)).filter((id) => fx.orderIds.includes(id)),
      );
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
      mocks.captureException.mockReset();
    });

    /** The sweep's clock, just past the wait for an order created now. */
    const later = () => Date.now() + RECEIPT_WAIT_MS + 60_000;

    it('waits half an hour, and says so in minutes', () => {
      // Benyamin's call: a held last unit is free again within the half hour.
      expect(RECEIPT_WAIT_MS).toBe(30 * 60 * 1000);
      expect(RECEIPT_EXPIRED_REASON).toBe('رسید پرداخت در مهلت ۳۰ دقیقه نرسید');
    });

    it('cancels an order whose receipt never came, returns its stock and says why', async () => {
      const { product, order } = await placed(ORDER_STATUSES.AWAITING_RECEIPT);

      expect(await expireReceiptOrders(later())).toBeGreaterThanOrEqual(1);

      expect(await rowOf(order.id)).toMatchObject({
        status: ORDER_STATUSES.CANCELLED,
        reason: RECEIPT_EXPIRED_REASON,
      });
      expect(await stockOf(product.id)).toBe(STOCK + QTY);
    });

    it('leaves an order still inside its wait', async () => {
      const { product, order } = await placed(ORDER_STATUSES.AWAITING_RECEIPT);

      await expireReceiptOrders(Date.now() + RECEIPT_WAIT_MS - 60_000);

      expect(await statusOf(order.id)).toBe(ORDER_STATUSES.AWAITING_RECEIPT);
      expect(await stockOf(product.id)).toBe(STOCK);
    });

    it.each([ORDER_STATUSES.PROCESSING, ORDER_STATUSES.PENDING_PAYMENT])(
      'leaves an old %s order alone',
      async (status) => {
        const { order } = await placed(status);

        await expireReceiptOrders(later());

        expect(await statusOf(order.id)).toBe(status);
      },
    );

    it('reports an order that fails with its id, and still expires the rest', async () => {
      const poisoned = await placed(ORDER_STATUSES.AWAITING_RECEIPT);
      const healthy = await placed(ORDER_STATUSES.AWAITING_RECEIPT);
      const failure = new Error('corrupt row');
      const realCas = OrderDao.casStatus.bind(OrderDao);
      vi.spyOn(OrderDao, 'casStatus').mockImplementation((tx, id, ...rest) =>
        id === poisoned.order.id
          ? Promise.reject(failure)
          : realCas(tx, id, ...rest),
      );

      expect(await expireReceiptOrders(later())).toBe(1);

      expect(await statusOf(healthy.order.id)).toBe(ORDER_STATUSES.CANCELLED);
      expect(await statusOf(poisoned.order.id)).toBe(
        ORDER_STATUSES.AWAITING_RECEIPT,
      );
      expect(mocks.captureException).toHaveBeenCalledWith(failure, {
        extra: { orderId: poisoned.order.id },
      });
    });
  });
});
