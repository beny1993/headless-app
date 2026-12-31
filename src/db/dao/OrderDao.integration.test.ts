// Needs a live database — see src/db/test-db.ts.
import { afterEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ORDER_STATUSES } from '@/lib/orders/order-status';
import { ORDER_NO_MAX, ORDER_NO_MIN } from '@/lib/orders/order-number';
import { databaseReachable, importWithDb } from '@/db/test-db';
import { OrderFixtures } from '@/db/order-test-fixtures';

const { OrderDao } = await importWithDb(() => import('@/db/dao/OrderDao'));
const { ProductDao } = await importWithDb(() => import('@/db/dao/ProductDao'));
const { db } = await importWithDb(() => import('@/db'));

describe.skipIf(!databaseReachable)('OrderDao', () => {
  const fx = new OrderFixtures();
  afterEach(() => fx.cleanup());

  const setup = async () => {
    const user = await fx.user();
    const category = await fx.category();
    const product = await fx.product(category, { price: 200_000, stock: 10 });
    return { user, product };
  };

  it('creates an order with its line items in one call', async () => {
    const { user, product } = await setup();

    const order = await OrderDao.create(
      fx.buildOrder(user, [{ product, qty: 3 }]),
    );
    fx.remember(order.id);

    expect(order.items).toHaveLength(1);
    expect(order.items[0].qty).toBe(3);
    expect(order.items[0].orderId).toBe(order.id);
    expect(order.status).toBe(ORDER_STATUSES.PENDING_PAYMENT);
  });

  it('snapshots title, sku and unit price so a later product change cannot rewrite it', async () => {
    const { user, product } = await setup();
    const order = await OrderDao.create(
      fx.buildOrder(user, [{ product, qty: 2 }]),
    );
    fx.remember(order.id);
    const originalPrice = product.price;

    // The product is edited and re-priced after the order is placed.
    await ProductDao.update(product.id, {
      price: originalPrice + 500_000,
      title: 'عنوان جدید',
    });

    const reread = await OrderDao.getById(order.id);
    expect(reread?.items[0].unitPrice).toBe(originalPrice);
    expect(reread?.items[0].title).toBe(product.title);
    expect(reread?.items[0].sku).toBe(product.sku);
  });

  it('gives each order a random six-digit order_no, never a count', async () => {
    const { user, product } = await setup();

    const placed: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const order = await OrderDao.create(fx.buildOrder(user, [{ product }]));
      fx.remember(order.id);
      placed.push(order.orderNo);
    }

    for (const orderNo of placed) {
      expect(Number.isInteger(orderNo)).toBe(true);
      expect(orderNo).toBeGreaterThanOrEqual(ORDER_NO_MIN);
      expect(orderNo).toBeLessThanOrEqual(ORDER_NO_MAX);
    }
    expect(new Set(placed).size).toBe(placed.length);
    // A serial counts up by one per order; five random draws doing the same
    // would be a one-in-10^23 coincidence.
    const steps = placed.slice(1).map((n, i) => n - placed[i]);
    expect(steps.every((step) => step === 1)).toBe(false);
  });

  it('draws again when the number it drew already belongs to an order', async () => {
    const { user, product } = await setup();
    // `setseed` replays the same `random()` draws on the next call in this
    // connection, so the second order's first draw is the first order's number.
    const SEED = 0.42;
    const placeSeeded = () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select setseed(${SEED})`);
        return OrderDao.create(fx.buildOrder(user, [{ product }]), tx);
      });

    const first = await placeSeeded();
    fx.remember(first.id);
    const second = await placeSeeded();
    fx.remember(second.id);

    expect(second.orderNo).not.toBe(first.orderNo);
    expect(second.orderNo).toBeGreaterThanOrEqual(ORDER_NO_MIN);
    expect(second.orderNo).toBeLessThanOrEqual(ORDER_NO_MAX);
    // The clash rolled back only its savepoint: the order and its items stand.
    expect((await OrderDao.getById(second.id))?.items).toHaveLength(1);
  });

  it('reads an order back by its uuid, with its items', async () => {
    const { user, product } = await setup();
    const order = await OrderDao.create(
      fx.buildOrder(user, [{ product, qty: 2 }]),
    );
    fx.remember(order.id);

    const byId = await OrderDao.getById(order.id);

    expect(byId?.id).toBe(order.id);
    expect(byId?.items).toHaveLength(1);
  });

  it('returns null for an unknown id', async () => {
    expect(await OrderDao.getById(crypto.randomUUID())).toBeNull();
  });

  describe('countOpenForUser (interim open-order cap)', () => {
    it('counts only open orders — unpaid Zarinpal and receipt-less card to card — and only for the given user', async () => {
      const { user, product } = await setup();
      const other = await fx.user();

      // This user: three open orders (two pending_payment, one waiting for its
      // receipt), plus one of every other state — none of the others may count
      // toward the cap.
      const mine = [
        ORDER_STATUSES.PENDING_PAYMENT,
        ORDER_STATUSES.PENDING_PAYMENT,
        ORDER_STATUSES.AWAITING_RECEIPT,
        ORDER_STATUSES.PAID,
        ORDER_STATUSES.PROCESSING,
        ORDER_STATUSES.SHIPPED,
        ORDER_STATUSES.DELIVERED,
        ORDER_STATUSES.CANCELLED,
        ORDER_STATUSES.FAILED,
      ];
      for (const status of mine) {
        const o = await OrderDao.create(
          fx.buildOrder(user, [{ product }], { status }),
        );
        fx.remember(o.id);
      }

      // Another user's open order must not leak into this user's count.
      const theirs = await OrderDao.create(
        fx.buildOrder(other, [{ product }], {
          status: ORDER_STATUSES.PENDING_PAYMENT,
        }),
      );
      fx.remember(theirs.id);

      // 3, not 9: drop the status filter and this is 9; count pending_payment
      // alone and it is 2; drop the userId filter and it is 4.
      expect(await OrderDao.countOpenForUser(user.id)).toBe(3);
      expect(await OrderDao.countOpenForUser(other.id)).toBe(1);
    });

    it('returns 0 for a user with no open orders', async () => {
      const user = await fx.user();
      expect(await OrderDao.countOpenForUser(user.id)).toBe(0);
    });
  });

  it('round-trips a billion-Toman total through bigint mode:number', async () => {
    const { user, product } = await setup();
    const total = 1_000_000_000;

    const order = await OrderDao.create(
      fx.buildOrder(user, [{ product }], {
        subtotal: total,
        shippingFee: 0,
        total,
      }),
    );
    fx.remember(order.id);

    const reread = await OrderDao.getById(order.id);
    expect(reread?.total).toBe(total);
    expect(reread?.subtotal).toBe(total);
    expect(reread?.createdAt).toBeInstanceOf(Date);
  });
});
