// Migration 0025 names every nameless account after its first order's
// recipient, once, in every environment. It is hand-written SQL with a rule in
// it (fill only '', first order wins, never overwrite), so it gets tests like
// any other logic.
//
// It runs in a throwaway schema, as migration 0011's suite does: copies of
// `user` and `orders`, with `search_path` pointed at them, inside a transaction
// that is always rolled back. The migration's unqualified `"user"` and
// `"orders"` then resolve to the copies, so real rows are never read, locked or
// changed. Raw SQL appears here only because a migration cannot be exercised
// any other way. It lives here, not in src/db/migrations/: that folder is
// copied whole into the production image.
import { readFileSync } from 'node:fs';
import { asc, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Tx } from '@/db';
import { users } from '@/db/schema/auth';
import { orders } from '@/db/schema/orders';
import { ORDER_STATUSES, PAYMENT_METHODS } from '@/lib/orders/order-status';
import { inScratchSchema } from '@/db/migration-probe';
import { databaseReachable } from '@/db/test-db';

// Relative to the repo root, where vitest runs.
const MIGRATION = readFileSync(
  'src/db/migrations/0025_account_name_from_first_order.sql',
  'utf8',
);

const MINUTE = 60_000;
const NBSP = String.fromCharCode(0xa0);
const ZWNJ = String.fromCharCode(0x200c);
const ZWSP = String.fromCharCode(0x200b);
/** Format characters (ZWNJ, ZWSP, bidi marks…) and NBSP — built, never typed. */
const INVISIBLE = new RegExp(`[\\p{Cf}${NBSP}]`, 'u');

describe('migration 0025 — the file', () => {
  it('carries no invisible character — each is constructed with chr()', () => {
    expect(MIGRATION).not.toMatch(INVISIBLE);
    expect(MIGRATION).toContain('chr(8204)');
  });
});
const T0 = new Date('2026-01-01T00:00:00Z');

describe.skipIf(!databaseReachable)('migration 0025 — the statement', () => {
  const inScratch = (run: (tx: Tx) => Promise<void>) =>
    inScratchSchema('migration_0025_probe', ['user', 'orders'], run);

  const migrate = (tx: Tx) => tx.execute(sql.raw(MIGRATION));

  const account = async (tx: Tx, id: string, name: string) => {
    await tx.insert(users).values({ id, name, email: `${id}@example.com` });
  };

  /** An order of `userId`'s, `minutes` after T0, for `recipientName`. */
  const order = async (
    tx: Tx,
    userId: string,
    recipientName: string,
    minutes: number,
    status: (typeof ORDER_STATUSES)[keyof typeof ORDER_STATUSES] = ORDER_STATUSES.PROCESSING,
  ) => {
    await tx.insert(orders).values({
      userId,
      status,
      paymentMethod: PAYMENT_METHODS.COD,
      subtotal: 100_000,
      shippingFee: 0,
      total: 100_000,
      provinceName: 'تهران',
      recipientName,
      recipientPhone: '+989120000000',
      city: 'تهران',
      addressLine: 'خیابان آزمایشی',
      createdAt: new Date(T0.getTime() + minutes * MINUTE),
    });
  };

  const names = (tx: Tx) =>
    tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .orderBy(asc(users.id));

  it('names a nameless account after its oldest order, in any status', async () => {
    await inScratch(async (tx) => {
      await account(tx, 'a', '');
      await order(tx, 'a', 'علی رضایی', 5);
      // The oldest one, cancelled since — still the name the shopper typed.
      await order(tx, 'a', 'مرضیه جلیلی', 1, ORDER_STATUSES.CANCELLED);

      await migrate(tx);

      expect(await names(tx)).toEqual([{ id: 'a', name: 'مرضیه جلیلی' }]);
    });
  });

  it('never overwrites a name that is already set', async () => {
    await inScratch(async (tx) => {
      await account(tx, 'a', 'سارا محمدی');
      await order(tx, 'a', 'مرضیه جلیلی', 1);

      await migrate(tx);

      expect(await names(tx)).toEqual([{ id: 'a', name: 'سارا محمدی' }]);
    });
  });

  it('leaves an account with no order nameless', async () => {
    await inScratch(async (tx) => {
      await account(tx, 'a', '');
      await account(tx, 'b', '');
      await order(tx, 'b', 'مرضیه جلیلی', 1);

      await migrate(tx);

      expect(await names(tx)).toEqual([
        { id: 'a', name: '' },
        { id: 'b', name: 'مرضیه جلیلی' },
      ]);
    });
  });

  it('passes over a recipient with nothing visible and trims the one it copies', async () => {
    await inScratch(async (tx) => {
      await account(tx, 'a', '');
      await account(tx, 'b', '');
      await order(tx, 'a', '   ', 1);
      await order(tx, 'a', ` ${ZWNJ}${NBSP}${ZWSP} `, 2);
      await order(tx, 'a', `${NBSP} مرضیه جلیلی\t`, 3);
      await order(tx, 'b', ZWNJ, 1);

      await migrate(tx);

      expect(await names(tx)).toEqual([
        { id: 'a', name: 'مرضیه جلیلی' },
        { id: 'b', name: '' },
      ]);
    });
  });

  it('keeps a ZWNJ inside a name, where Persian writes one', async () => {
    await inScratch(async (tx) => {
      await account(tx, 'a', '');
      await order(tx, 'a', `مهسا محمدی${ZWNJ}نژاد`, 1);

      await migrate(tx);

      expect(await names(tx)).toEqual([
        { id: 'a', name: `مهسا محمدی${ZWNJ}نژاد` },
      ]);
    });
  });

  it('marks a renamed account updated, and only that one', async () => {
    await inScratch(async (tx) => {
      const longAgo = new Date('2020-01-01T00:00:00Z');
      await account(tx, 'a', '');
      await account(tx, 'b', '');
      await tx.update(users).set({ updatedAt: longAgo });
      await order(tx, 'a', 'مرضیه جلیلی', 1);

      await migrate(tx);

      const rows = await tx
        .select({ id: users.id, updatedAt: users.updatedAt })
        .from(users)
        .orderBy(asc(users.id));
      expect(rows[0].updatedAt.getTime()).toBeGreaterThan(longAgo.getTime());
      expect(rows[1].updatedAt).toEqual(longAgo);
    });
  });

  it('is idempotent — a second run changes nothing', async () => {
    await inScratch(async (tx) => {
      await account(tx, 'a', '');
      await order(tx, 'a', 'مرضیه جلیلی', 1);
      await migrate(tx);
      await order(tx, 'a', 'علی رضایی', 0);

      await migrate(tx);

      expect(await names(tx)).toEqual([{ id: 'a', name: 'مرضیه جلیلی' }]);
    });
  });
});
