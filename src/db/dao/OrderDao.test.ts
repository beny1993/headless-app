// The order-number retry's edges, which a live database cannot reach on demand:
// a range so full that every draw clashes, and a failure that is not a clash.
// The clash that does resolve is proven for real in OrderDao.integration.test.ts.
import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/db';
import type { OrderInput } from '@/db/dao/OrderDao';
import { ORDER_NO_ATTEMPTS } from '@/lib/orders/order-number';

vi.mock('@/db', () => ({ db: {} }));

const { OrderDao } = await import('./OrderDao');

const pgError = (constraint: string) =>
  Object.assign(new Error('duplicate key'), { code: '23505', constraint });

/** A transaction whose every savepoint insert fails with `error`. */
const failingTx = (error: unknown) => {
  const transaction = vi.fn(async () => {
    throw error;
  });
  return { tx: { transaction } as unknown as Tx, transaction };
};

const input = { items: [] } as unknown as OrderInput;

describe('OrderDao.create — order number draws', () => {
  it(`gives up after ${ORDER_NO_ATTEMPTS} clashing draws, naming the range to widen`, async () => {
    const clash = pgError('orders_order_no_unique');
    const { tx, transaction } = failingTx(clash);

    const failure = await OrderDao.create(input, tx).catch((e: unknown) => e);

    expect(transaction).toHaveBeenCalledTimes(ORDER_NO_ATTEMPTS);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('ORDER_NO_MIN..ORDER_NO_MAX');
    expect((failure as Error).cause).toBe(clash);
  });

  it('never retries another unique violation, such as a reused idempotency key', async () => {
    const other = pgError('orders_user_idempotency_key_unique');
    const { tx, transaction } = failingTx(other);

    await expect(OrderDao.create(input, tx)).rejects.toBe(other);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('never retries an error that is not a unique violation', async () => {
    const down = new Error('connection terminated');
    const { tx, transaction } = failingTx(down);

    await expect(OrderDao.create(input, tx)).rejects.toBe(down);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('finds the clash when drizzle wraps the pg error at `cause`', async () => {
    const wrapped = Object.assign(new Error('Failed query'), {
      cause: pgError('orders_order_no_unique'),
    });
    const { tx, transaction } = failingTx(wrapped);

    await expect(OrderDao.create(input, tx)).rejects.toThrow(
      'ORDER_NO_MIN..ORDER_NO_MAX',
    );
    expect(transaction).toHaveBeenCalledTimes(ORDER_NO_ATTEMPTS);
  });
});
