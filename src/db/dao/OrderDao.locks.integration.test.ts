// The lock strength of each single-order status reader on OrderDao, pinned
// against a live Postgres (src/db/test-db.ts): row locks are the database's,
// and a mocked `db` has none.
//
// Each reader is held open in one transaction while a second connection asks
// for the same row with NOWAIT, so a conflict answers at once with 55P03
// instead of a wait. Postgres's conflict table makes the probes exact:
//   · `key share` (what the foreign-key check behind a payment insert takes)
//     conflicts only with `update` — so it tells `update` from `no key update`;
//   · `share` conflicts with `no key update` and `update`, not with itself or
//     `key share` — so it tells `no key update` from anything weaker;
//   · `update` conflicts with every row lock — so it passing means none held.
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { holdRowLock, OrderFixtures } from '@/db/order-test-fixtures';
import { orders } from '@/db/schema/orders';
import { databaseReachable, importWithDb, testDb } from '@/db/test-db';
import { ORDER_STATUSES } from '@/lib/orders/order-status';

const { OrderDao } = await importWithDb(() => import('@/db/dao/OrderDao'));

type Strength = 'update' | 'no key update' | 'share' | 'key share';

/** Take `strength` on the order from another connection, without waiting. */
const probe = (orderId: string, strength: Strength) =>
  testDb.transaction((tx) =>
    tx
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for(strength, { noWait: true }),
  );

const LOCKED = { cause: { code: '55P03' } };

describe.skipIf(!databaseReachable)('OrderDao status readers', () => {
  const fx = new OrderFixtures();
  afterEach(() => fx.cleanup());

  const placeOrder = async () => {
    const user = await fx.user();
    const product = await fx.product(await fx.category());
    const order = await OrderDao.create(fx.buildOrder(user, [{ product }]));
    fx.remember(order.id);
    return { user, order };
  };

  /** Run `read` in a held transaction, then `check` while it holds. */
  const whileHeld = async (
    read: Parameters<typeof holdRowLock>[0],
    check: () => Promise<void>,
  ) => {
    const holder = await holdRowLock(read);
    try {
      await check();
    } finally {
      await holder.release();
    }
  };

  describe('getStatus', () => {
    it('reads the status and takes no lock', async () => {
      const { order } = await placeOrder();
      let status: unknown;

      await whileHeld(
        async (tx) => (status = await OrderDao.getStatus(tx, order.id)),
        () => expect(probe(order.id, 'update')).resolves.toHaveLength(1),
      );
      expect(status).toBe(ORDER_STATUSES.PENDING_PAYMENT);
    });

    it('answers null for no such order', async () => {
      await expect(
        testDb.transaction((tx) => OrderDao.getStatus(tx, crypto.randomUUID())),
      ).resolves.toBeNull();
    });
  });

  describe('lockFacts', () => {
    it('holds `no key update`: a referencing insert passes, a share lock waits', async () => {
      const { order } = await placeOrder();

      await whileHeld(
        (tx) => OrderDao.lockFacts(tx, order.id),
        async () => {
          await expect(probe(order.id, 'key share')).resolves.toHaveLength(1);
          await expect(probe(order.id, 'share')).rejects.toMatchObject(LOCKED);
        },
      );
    });

    it('locks the owner’s own order the same way', async () => {
      const { user, order } = await placeOrder();

      await whileHeld(
        (tx) => OrderDao.lockFacts(tx, order.id, { ownerId: user.id }),
        () => expect(probe(order.id, 'share')).rejects.toMatchObject(LOCKED),
      );
    });

    it('answers null for someone else’s order and leaves it unlocked', async () => {
      const { order } = await placeOrder();
      const stranger = await fx.user();
      let facts: unknown;

      await whileHeld(
        async (tx) =>
          (facts = await OrderDao.lockFacts(tx, order.id, {
            ownerId: stranger.id,
          })),
        () => expect(probe(order.id, 'update')).resolves.toHaveLength(1),
      );
      expect(facts).toBeNull();
    });
  });

  describe('lockStatus', () => {
    it('holds `update`: even a referencing insert’s key share waits', async () => {
      const { order } = await placeOrder();
      let status: unknown;

      await whileHeld(
        async (tx) => (status = await OrderDao.lockStatus(tx, order.id)),
        () =>
          expect(probe(order.id, 'key share')).rejects.toMatchObject(LOCKED),
      );
      expect(status).toBe(ORDER_STATUSES.PENDING_PAYMENT);
    });

    it('answers null for no such order', async () => {
      await expect(
        testDb.transaction((tx) =>
          OrderDao.lockStatus(tx, crypto.randomUUID()),
        ),
      ).resolves.toBeNull();
    });
  });
});
