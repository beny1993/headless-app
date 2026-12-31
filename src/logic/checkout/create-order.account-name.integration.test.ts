// A phone sign-up is born nameless, and no page lets a shopper type a name, so
// checkout names the account: the first order's recipient name fills a blank
// account name, in the order's own transaction. Needs a live database (see
// src/db/test-db.ts) because what it proves is a guarded UPDATE that commits or
// rolls back with the order.
//
//   · a blank name takes the recipient name, trimmed
//   · a set name is never overwritten, by a first or a later order
//   · a checkout that fails or is refused names nothing
//   · only the ordering account is touched
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { users } from '@/db/schema/auth';
import { provinces, shippingRates } from '@/db/schema/shipping';
import { PAYMENT_METHODS } from '@/lib/orders/order-status';
import { databaseReachable, importWithDb, testDb } from '@/db/test-db';
import { OrderFixtures } from '@/db/order-test-fixtures';
import type { CheckoutInput } from '@/lib/checkout/checkout-input';

const { createOrder } = await importWithDb(
  () => import('@/logic/checkout/create-order'),
);
const { PaymentDao } = await importWithDb(() => import('@/db/dao/PaymentDao'));
const { ShippingRateDao } = await importWithDb(
  () => import('@/db/dao/ShippingRateDao'),
);

const token = () => crypto.randomUUID().slice(0, 12);

describe.skipIf(!databaseReachable)('createOrder — the account name', () => {
  const fx = new OrderFixtures();
  const provinceIds: number[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await fx.cleanup();
    for (const id of provinceIds.splice(0)) {
      await testDb
        .delete(shippingRates)
        .where(eq(shippingRates.provinceId, id));
      await testDb.delete(provinces).where(eq(provinces.id, id));
    }
  });

  /** A customer whose stored name is `name`, as a phone sign-up leaves it. */
  const customer = async (name: string) => {
    const user = await fx.user();
    await testDb.update(users).set({ name }).where(eq(users.id, user.id));
    return user;
  };

  const nameOf = async (id: string) => {
    const [row] = await testDb
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, id));
    return row.name;
  };

  /** A one-line order for `recipientName`, against a fresh product. */
  const orderInput = async (
    recipientName: string,
    { stock = 5, qty = 1 } = {},
  ): Promise<CheckoutInput> => {
    const prov = await ShippingRateDao.upsertProvinceWithRate({
      name: `استان آزمایشی-${token()}`,
      fee: 50_000,
    });
    provinceIds.push(prov.provinceId);
    const product = await fx.product(await fx.category(), { stock });
    return {
      items: [{ productId: product.id, qty }],
      address: {
        recipientName,
        recipientPhone: '09120000000',
        provinceId: prov.provinceId,
        city: 'تهران',
        postalCode: '1234567890',
        addressLine: 'خیابان آزمایشی، پلاک ۱',
      },
      paymentMethod: PAYMENT_METHODS.COD,
    };
  };

  const place = async (userId: string, input: CheckoutInput) => {
    const order = await createOrder(userId, input);
    fx.remember(order.id);
    return order;
  };

  it('names a nameless account after its first order’s recipient', async () => {
    const user = await customer('');

    await place(user.id, await orderInput('مرضیه جلیلی'));

    expect(await nameOf(user.id)).toBe('مرضیه جلیلی');
  });

  it('stores the name trimmed, even from a caller that skipped the route', async () => {
    const user = await customer('');

    await place(user.id, await orderInput('  مرضیه جلیلی  '));

    expect(await nameOf(user.id)).toBe('مرضیه جلیلی');
  });

  it('leaves the account nameless for a recipient with nothing visible, so a later order still names it', async () => {
    const user = await customer('');

    await place(user.id, await orderInput(String.fromCharCode(0x200c)));
    expect(await nameOf(user.id)).toBe('');

    await place(user.id, await orderInput('مرضیه جلیلی'));
    expect(await nameOf(user.id)).toBe('مرضیه جلیلی');
  });

  it('never overwrites a name the account already has', async () => {
    const user = await customer('سارا محمدی');

    await place(user.id, await orderInput('مرضیه جلیلی'));

    expect(await nameOf(user.id)).toBe('سارا محمدی');
  });

  it('keeps the first order’s name when a later order goes to someone else', async () => {
    const user = await customer('');

    await place(user.id, await orderInput('مرضیه جلیلی'));
    await place(user.id, await orderInput('علی رضایی'));

    expect(await nameOf(user.id)).toBe('مرضیه جلیلی');
  });

  it('names nothing when the checkout fails after the name was written', async () => {
    const user = await customer('');
    // The COD payment row is the transaction's last write, after the name:
    // failing it proves the name rolls back with the order, not just that a
    // checkout refused early never reached it.
    vi.spyOn(PaymentDao, 'create').mockRejectedValueOnce(new Error('boom'));

    await expect(
      createOrder(user.id, await orderInput('مرضیه جلیلی')),
    ).rejects.toThrow('boom');

    expect(await nameOf(user.id)).toBe('');
  });

  it('names nothing when the checkout is refused', async () => {
    const user = await customer('');
    // More than the shelf holds: the oversell guard refuses.
    const input = await orderInput('مرضیه جلیلی', { stock: 1, qty: 2 });

    await expect(createOrder(user.id, input)).rejects.toThrow();

    expect(await nameOf(user.id)).toBe('');
  });

  it('touches only the account that ordered', async () => {
    const user = await customer('');
    const bystander = await customer('');

    await place(user.id, await orderInput('مرضیه جلیلی'));

    expect(await nameOf(bystander.id)).toBe('');
  });
});
