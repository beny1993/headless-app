// Request-level tests for the admin order API, driven through the real Hono `app`
// — so they prove the mount order in ../index.ts (the `/admin/*` guard runs before
// every handler) and the whole read/transition path, not a handler in isolation.
// Only the session lookup is mocked.
//
// Three things carry the weight:
//   · the authz matrix — 401 anon, 403 customer, on every verb;
//   · the admin projection — authority/refId/method/amount reach the admin, the
//     raw `gatewayResponse` never does;
//   · the full 8×8 transition matrix — every legal admin edge succeeds and every
//     other pair is refused SERVER-SIDE, including `pending_payment → paid/failed`
//     (a legal machine edge the admin must not be able to trigger);
//   · a cancel always carries a reason — refused without one, stored with one.
import { eq, inArray } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { PET_TYPES, categories, products } from '@/db/schema/catalog';
import { users } from '@/db/schema/auth';
import { orders } from '@/db/schema/orders';
import { databaseReachable, importWithDb, testDb } from '@/db/test-db';
import {
  API_PATHS,
  apiAdminOrderConfirmPaymentPath,
  apiAdminOrderTransitionsPath,
} from '@/lib/constant/paths';
import type { ApiResponse } from '@/lib/hono/envelope';
import {
  DELIVERY_METHODS,
  type DeliveryMethod,
} from '@/lib/orders/delivery-method';
import {
  TRACKING_CODE_MAX,
  TRACKING_CODE_REQUIRED_MESSAGE,
} from '@/lib/orders/tracking';
import {
  adminNextStatuses,
  CANCELLATION_REASON_MAX,
  CANCELLATION_REASON_REQUIRED_MESSAGE,
  ORDER_STATUS_VALUES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type OrderStatus,
  type PaymentMethod,
} from '@/lib/orders/order-status';

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ isAuthenticatedUser: mocks.getSession }));

const { app } = await importWithDb(() => import('@/lib/hono'));
const { OrderDao } = await importWithDb(() => import('@/db/dao/OrderDao'));
const { PaymentDao } = await importWithDb(() => import('@/db/dao/PaymentDao'));

const asAdmin = () =>
  mocks.getSession.mockResolvedValue({
    user: { id: 'admin-1', role: 'admin' },
    session: { id: 's1' },
  });
const asCustomer = () =>
  mocks.getSession.mockResolvedValue({
    user: { id: 'cust-1', role: 'customer' },
    session: { id: 's2' },
  });
const anon = () => mocks.getSession.mockResolvedValue(null);

const adminOrderPath = (id: string) => `${API_PATHS.ADMIN_ORDERS}/${id}`;

describe.skipIf(!databaseReachable)('admin order API', () => {
  // Shared setup — one user/category/product backs every seeded order, so the
  // matrix is ~49 order inserts, not 49 of everything. Torn down once at the end.
  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdOrderIds: string[] = [];
  let productId: string;

  beforeAll(async () => {
    const [user] = await testDb
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        name: 'مشتری',
        email: `o-${crypto.randomUUID()}@x.test`,
      })
      .returning();
    createdUserIds.push(user.id);
    const [category] = await testDb
      .insert(categories)
      .values({ title: 'دسته', slug: `ao-${crypto.randomUUID().slice(0, 8)}` })
      .returning();
    createdCategoryIds.push(category.id);
    const [product] = await testDb
      .insert(products)
      .values({
        title: 'محصول',
        slug: `ao-${crypto.randomUUID().slice(0, 8)}`,
        sku: `AO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        price: 100_000,
        stock: 1000,
        categoryId: category.id,
        petTypes: [PET_TYPES.CAT],
      })
      .returning();
    createdProductIds.push(product.id);
    productId = product.id;
  });

  afterEach(() => mocks.getSession.mockReset());

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await testDb.delete(orders).where(inArray(orders.id, createdOrderIds));
    }
    if (createdProductIds.length > 0) {
      await testDb
        .delete(products)
        .where(inArray(products.id, createdProductIds));
    }
    if (createdCategoryIds.length > 0) {
      await testDb
        .delete(categories)
        .where(inArray(categories.id, createdCategoryIds));
    }
    if (createdUserIds.length > 0) {
      await testDb.delete(users).where(inArray(users.id, createdUserIds));
    }
  });

  const json = (path: string, method: string, b?: unknown) =>
    app.request(path, {
      method,
      ...(b === undefined
        ? {}
        : {
            body: JSON.stringify(b),
            headers: { 'content-type': 'application/json' },
          }),
    });

  const parse = async <T>(res: Response) => ({
    status: res.status,
    body: (await res.json()) as ApiResponse<T>,
  });

  /** Seed one Zarinpal order directly in `status` (no walking the machine). */
  const seedOrder = async (
    status: OrderStatus,
    // Only a card-to-card order ever waits for a receipt.
    method: PaymentMethod = status === ORDER_STATUSES.AWAITING_RECEIPT
      ? PAYMENT_METHODS.COD
      : PAYMENT_METHODS.ZARINPAL,
    deliveryMethod: DeliveryMethod = DELIVERY_METHODS.POST,
  ) => {
    const order = await OrderDao.create({
      userId: createdUserIds[0],
      status,
      paymentMethod: method,
      deliveryMethod,
      subtotal: 100_000,
      shippingFee: 50_000,
      total: 150_000,
      provinceName: 'تهران',
      recipientName: 'گیرنده آزمایشی',
      recipientPhone: '+989120000000',
      city: 'تهران',
      postalCode: '1234567890',
      addressLine: 'خیابان آزمایشی، پلاک ۱',
      items: [
        { productId, title: 'محصول', sku: 'AO-1', unitPrice: 100_000, qty: 1 },
      ],
    });
    createdOrderIds.push(order.id);
    // A card-to-card order is born with its one pending payment row.
    if (method === PAYMENT_METHODS.COD) {
      await PaymentDao.create({
        orderId: order.id,
        method,
        amount: order.total,
      });
    }
    return order;
  };

  // ── Authorization ───────────────────────────────────────────────────────────

  describe('authorization', () => {
    it('answers 401 without a session on read and transition', async () => {
      anon();
      const id = crypto.randomUUID();
      const calls = await Promise.all([
        json(adminOrderPath(id), 'GET'),
        json(apiAdminOrderTransitionsPath(id), 'POST', {
          to: ORDER_STATUSES.PROCESSING,
        }),
      ]);
      expect(calls.map((c) => c.status)).toEqual([401, 401]);
    });

    it('answers 403 to a signed-in customer on read and transition', async () => {
      asCustomer();
      const id = crypto.randomUUID();
      const calls = await Promise.all([
        json(adminOrderPath(id), 'GET'),
        json(apiAdminOrderTransitionsPath(id), 'POST', {
          to: ORDER_STATUSES.PROCESSING,
        }),
      ]);
      expect(calls.map((c) => c.status)).toEqual([403, 403]);
    });

    it('refuses before parsing — a customer POSTing junk still gets 403', async () => {
      asCustomer();
      const res = await json(
        apiAdminOrderTransitionsPath(crypto.randomUUID()),
        'POST',
        { to: 'not-a-status' },
      );
      expect(res.status).toBe(403);
    });
  });

  // ── Detail read + admin projection ──────────────────────────────────────────

  describe('GET /admin/orders/{id}', () => {
    it.each([
      [true, true],
      [false, false],
      [undefined, false],
      ['true', false],
      [1, false],
      [null, false],
    ])(
      'projects only the boolean refund flag (%s), never gatewayResponse',
      async (flag, expected) => {
        const order = await seedOrder(ORDER_STATUSES.PAID);
        await PaymentDao.create({
          orderId: order.id,
          method: PAYMENT_METHODS.ZARINPAL,
          status: PAYMENT_STATUSES.PAID,
          amount: order.total,
          authority: `AUTH-${order.id}`,
          refId: 'REF-123',
          cardPan: '6037********1234',
          gatewayResponse: {
            secret: 'SECRET_BLOB_MARKER',
            pan: 'raw',
            needsManualRefund: flag,
          },
          paidAt: new Date(),
        });

        asAdmin();
        const { status, body } = await parse<{
          status: string;
          payments: {
            method: string;
            status: string;
            amount: number;
            authority: string | null;
            refId: string | null;
            cardPan: string | null;
            needsManualRefund: boolean;
          }[];
        }>(await json(adminOrderPath(order.id), 'GET'));

        expect(status).toBe(200);
        if (body.status !== 'success') throw new Error(body.message);
        const payment = body.data.payments[0];
        // The admin sees more than a customer does…
        expect(payment.authority).toBe(`AUTH-${order.id}`);
        expect(payment.refId).toBe('REF-123');
        expect(payment.method).toBe(PAYMENT_METHODS.ZARINPAL);
        expect(payment.amount).toBe(order.total);
        expect(payment.cardPan).toBe('6037********1234');
        expect(payment.needsManualRefund).toBe(expected);

        // …but the raw gateway blob is not in the response at all.
        const raw = JSON.stringify(body);
        expect(raw).not.toContain('gatewayResponse');
        expect(raw).not.toContain('SECRET_BLOB_MARKER');
      },
    );

    it('404s an unknown id and 400s a malformed id', async () => {
      asAdmin();
      const missing = await json(adminOrderPath(crypto.randomUUID()), 'GET');
      expect(missing.status).toBe(404);
      const malformed = await json(`/api/admin/orders/not-a-uuid`, 'GET');
      expect(malformed.status).toBe(400);
    });
  });

  // ── Transition matrix ────────────────────────────────────────────────────────

  describe('POST /admin/orders/{id}/transitions', () => {
    const pairs = ORDER_STATUS_VALUES.flatMap((from) =>
      ORDER_STATUS_VALUES.map((to) => [from, to] as const),
    );

    it('covers all 64 ordered (from, to) pairs', () => {
      expect(pairs).toHaveLength(64);
    });

    it.each(pairs)(
      'from %s to %s: 200 iff it is an admin-legal edge, else 400',
      async (from, to) => {
        const order = await seedOrder(from);
        asAdmin();
        // Every request carries a reason and a tracking code, so a legal
        // cancel or ship is refused for the edge alone — never for the field
        // it now needs.
        const res = await json(apiAdminOrderTransitionsPath(order.id), 'POST', {
          to,
          reason: 'دلیل آزمایشی',
          trackingCode: '123456789012345678901234',
        });
        const legal = adminNextStatuses(from).includes(to);
        expect(res.status).toBe(legal ? 200 : 400);
        if (legal) {
          const after = await testDb
            .select({ status: orders.status })
            .from(orders)
            .where(eq(orders.id, order.id))
            .limit(1);
          expect(after[0].status).toBe(to);
        }
      },
    );

    it('rejects the gateway-owned targets from pending_payment (400, row untouched)', async () => {
      for (const to of [ORDER_STATUSES.PAID, ORDER_STATUSES.FAILED]) {
        const order = await seedOrder(ORDER_STATUSES.PENDING_PAYMENT);
        asAdmin();
        const res = await json(apiAdminOrderTransitionsPath(order.id), 'POST', {
          to,
        });
        expect(res.status).toBe(400);
        const [row] = await testDb
          .select({ status: orders.status })
          .from(orders)
          .where(eq(orders.id, order.id))
          .limit(1);
        expect(row.status).toBe(ORDER_STATUSES.PENDING_PAYMENT);
      }
    });

    it('returns the updated admin projection on success, still without gatewayResponse', async () => {
      const order = await seedOrder(ORDER_STATUSES.PAID);
      await PaymentDao.create({
        orderId: order.id,
        method: PAYMENT_METHODS.ZARINPAL,
        status: PAYMENT_STATUSES.PAID,
        amount: order.total,
        authority: 'AUTH-OK',
        refId: 'REF-OK',
        gatewayResponse: { secret: 'SECRET_BLOB_MARKER' },
        paidAt: new Date(),
      });
      asAdmin();
      const { status, body } = await parse<{ status: string }>(
        await json(apiAdminOrderTransitionsPath(order.id), 'POST', {
          to: ORDER_STATUSES.PROCESSING,
        }),
      );
      expect(status).toBe(200);
      if (body.status !== 'success') throw new Error(body.message);
      expect(body.data.status).toBe(ORDER_STATUSES.PROCESSING);
      expect(JSON.stringify(body)).not.toContain('SECRET_BLOB_MARKER');
    });

    describe('the post tracking code', () => {
      const ship = (id: string, trackingCode?: string) =>
        json(apiAdminOrderTransitionsPath(id), 'POST', {
          to: ORDER_STATUSES.SHIPPED,
          ...(trackingCode === undefined ? {} : { trackingCode }),
        });

      const rowOf = async (id: string) =>
        (
          await testDb
            .select({ status: orders.status, code: orders.trackingCode })
            .from(orders)
            .where(eq(orders.id, id))
            .limit(1)
        )[0];

      it.each([
        ['no code', undefined],
        ['a blank code', ''],
        ['a code of spaces', '   '],
      ])(
        'refuses to ship a post order with %s — Persian, order untouched',
        async (_, trackingCode) => {
          // A paid Zarinpal order: nothing but the code stands in its way.
          const order = await seedOrder(ORDER_STATUSES.PROCESSING);
          asAdmin();
          const { status, body } = await parse(
            await ship(order.id, trackingCode),
          );
          expect(status).toBe(400);
          expect(body).toEqual({
            status: 'error',
            message: TRACKING_CODE_REQUIRED_MESSAGE,
          });
          expect(await rowOf(order.id)).toEqual({
            status: ORDER_STATUSES.PROCESSING,
            code: null,
          });
        },
      );

      it.each([
        ['letters that are not Latin', 'کد رهگیری'],
        ['too few characters', '1234567'],
        ['one past the cap', '1'.repeat(TRACKING_CODE_MAX + 1)],
        ['a bidi control', `12345678${String.fromCharCode(0x202e)}9`],
      ])('refuses a code with %s', async (_, trackingCode) => {
        const order = await seedOrder(
          ORDER_STATUSES.PROCESSING,
          PAYMENT_METHODS.COD,
        );
        asAdmin();
        expect((await ship(order.id, trackingCode)).status).toBe(400);
        expect((await rowOf(order.id)).status).toBe(ORDER_STATUSES.PROCESSING);
      });

      it('stores the code folded to ASCII and answers with it', async () => {
        const order = await seedOrder(
          ORDER_STATUSES.PROCESSING,
          PAYMENT_METHODS.ZARINPAL,
        );
        asAdmin();
        const { status, body } = await parse<{ trackingCode: string | null }>(
          await ship(order.id, '۱۲۳۴ ۵۶۷۸ ۹۰۱۲ ۳۴۵۶'),
        );
        expect(status).toBe(200);
        if (body.status !== 'success') throw new Error(body.message);
        expect(body.data.trackingCode).toBe('1234567890123456');
        expect(await rowOf(order.id)).toEqual({
          status: ORDER_STATUSES.SHIPPED,
          code: '1234567890123456',
        });
      });

      it('ships a courier order without one, and stores none even if sent', async () => {
        for (const trackingCode of [undefined, '1234567890123456']) {
          const order = await seedOrder(
            ORDER_STATUSES.PROCESSING,
            PAYMENT_METHODS.ZARINPAL,
            DELIVERY_METHODS.COURIER,
          );
          asAdmin();
          expect((await ship(order.id, trackingCode)).status).toBe(200);
          expect(await rowOf(order.id)).toEqual({
            status: ORDER_STATUSES.SHIPPED,
            code: null,
          });
        }
      });

      it('ignores a code sent with any move but a ship', async () => {
        const order = await seedOrder(
          ORDER_STATUSES.AWAITING_RECEIPT,
          PAYMENT_METHODS.COD,
        );
        asAdmin();
        const res = await json(apiAdminOrderTransitionsPath(order.id), 'POST', {
          to: ORDER_STATUSES.PROCESSING,
          trackingCode: '1234567890123456',
        });
        expect(res.status).toBe(200);
        expect(await rowOf(order.id)).toEqual({
          status: ORDER_STATUSES.PROCESSING,
          code: null,
        });
      });
    });

    describe('the cancellation reason', () => {
      const cancel = (id: string, reason?: string) =>
        json(apiAdminOrderTransitionsPath(id), 'POST', {
          to: ORDER_STATUSES.CANCELLED,
          ...(reason === undefined ? {} : { reason }),
        });

      const reasonOf = async (id: string) =>
        (
          await testDb
            .select({
              status: orders.status,
              reason: orders.cancellationReason,
            })
            .from(orders)
            .where(eq(orders.id, id))
            .limit(1)
        )[0];

      it.each([
        ['no reason', undefined],
        ['a blank reason', ''],
        ['a reason of spaces', '   '],
      ])(
        'refuses a cancel with %s — Persian, order untouched',
        async (_, reason) => {
          const order = await seedOrder(
            ORDER_STATUSES.AWAITING_RECEIPT,
            PAYMENT_METHODS.COD,
          );
          asAdmin();
          const { status, body } = await parse(await cancel(order.id, reason));
          expect(status).toBe(400);
          expect(body).toEqual({
            status: 'error',
            message: CANCELLATION_REASON_REQUIRED_MESSAGE,
          });
          expect(await reasonOf(order.id)).toEqual({
            status: ORDER_STATUSES.AWAITING_RECEIPT,
            reason: null,
          });
        },
      );

      it.each([
        ['one past the cap', 'ر'.repeat(CANCELLATION_REASON_MAX + 1)],
        ['a right-to-left mark', `دلیل${String.fromCharCode(0x200f)}۱`],
        ['a NUL', `دلیل${String.fromCharCode(0)}`],
        ['zero-width non-joiners only', String.fromCharCode(0x200c).repeat(2)],
      ])('refuses a reason carrying %s', async (_, reason) => {
        const order = await seedOrder(
          ORDER_STATUSES.PROCESSING,
          PAYMENT_METHODS.COD,
        );
        asAdmin();
        const res = await cancel(order.id, reason);
        expect(res.status).toBe(400);
        expect((await reasonOf(order.id)).status).toBe(
          ORDER_STATUSES.PROCESSING,
        );
      });

      it('stores the reason and answers with it', async () => {
        const order = await seedOrder(
          ORDER_STATUSES.PROCESSING,
          PAYMENT_METHODS.COD,
        );
        asAdmin();
        const { status, body } = await parse<{
          status: string;
          cancellationReason: string | null;
        }>(await cancel(order.id, '  مبلغ واریزی کمتر از سفارش است  '));
        expect(status).toBe(200);
        if (body.status !== 'success') throw new Error(body.message);
        expect(body.data.status).toBe(ORDER_STATUSES.CANCELLED);
        expect(body.data.cancellationReason).toBe(
          'مبلغ واریزی کمتر از سفارش است',
        );
        expect(await reasonOf(order.id)).toEqual({
          status: ORDER_STATUSES.CANCELLED,
          reason: 'مبلغ واریزی کمتر از سفارش است',
        });
      });
    });

    it('400s a malformed target status', async () => {
      const order = await seedOrder(ORDER_STATUSES.PAID);
      asAdmin();
      const res = await json(apiAdminOrderTransitionsPath(order.id), 'POST', {
        to: 'nonsense',
      });
      expect(res.status).toBe(400);
    });

    it('404s a transition on an unknown order', async () => {
      asAdmin();
      const res = await json(
        apiAdminOrderTransitionsPath(crypto.randomUUID()),
        'POST',
        { to: ORDER_STATUSES.PROCESSING },
      );
      expect(res.status).toBe(404);
    });
  });

  describe('POST /admin/orders/{id}/confirm-payment', () => {
    const confirm = (id: string) =>
      json(apiAdminOrderConfirmPaymentPath(id), 'POST');
    const paymentStatusOf = async (id: string) =>
      (await PaymentDao.listByOrder(id, testDb))[0]?.status;

    it('answers 401 without a session and 403 to a customer, paying nothing', async () => {
      const order = await seedOrder(
        ORDER_STATUSES.PROCESSING,
        PAYMENT_METHODS.COD,
      );
      anon();
      expect((await confirm(order.id)).status).toBe(401);
      asCustomer();
      expect((await confirm(order.id)).status).toBe(403);
      expect(await paymentStatusOf(order.id)).toBe(PAYMENT_STATUSES.PENDING);
    });

    it('confirms a processing card-to-card order and answers it with its payment paid', async () => {
      const order = await seedOrder(
        ORDER_STATUSES.PROCESSING,
        PAYMENT_METHODS.COD,
      );
      asAdmin();
      const { status, body } = await parse<{
        status: string;
        payments: { status: string }[];
      }>(await confirm(order.id));
      expect(status).toBe(200);
      if (body.status !== 'success') throw new Error('expected success');
      expect(body.data.status).toBe(ORDER_STATUSES.PROCESSING);
      expect(body.data.payments.map((p) => p.status)).toEqual([
        PAYMENT_STATUSES.PAID,
      ]);
      // A second tap is the same answer, not an error.
      expect((await confirm(order.id)).status).toBe(200);
    });

    it('answers 400 for an order with nothing to confirm', async () => {
      const waiting = await seedOrder(ORDER_STATUSES.AWAITING_RECEIPT);
      const zarinpal = await seedOrder(ORDER_STATUSES.PROCESSING);
      asAdmin();
      expect((await confirm(waiting.id)).status).toBe(400);
      expect((await confirm(zarinpal.id)).status).toBe(400);
      expect(await paymentStatusOf(waiting.id)).toBe(PAYMENT_STATUSES.PENDING);
    });

    it('answers 404 for an unknown order and 400 for a non-uuid id', async () => {
      asAdmin();
      expect((await confirm(crypto.randomUUID())).status).toBe(404);
      expect((await confirm('not-a-uuid')).status).toBe(400);
    });

    it('flags a manual refund on a confirmed card-to-card order cancelled afterwards', async () => {
      const order = await seedOrder(
        ORDER_STATUSES.PROCESSING,
        PAYMENT_METHODS.COD,
      );
      asAdmin();
      expect((await confirm(order.id)).status).toBe(200);
      const { status, body } = await parse<{
        status: string;
        payments: { status: string; needsManualRefund: boolean }[];
      }>(
        await json(apiAdminOrderTransitionsPath(order.id), 'POST', {
          to: ORDER_STATUSES.CANCELLED,
          reason: 'ناموجود شد',
        }),
      );
      expect(status).toBe(200);
      if (body.status !== 'success') throw new Error('expected success');
      expect(body.data.status).toBe(ORDER_STATUSES.CANCELLED);
      expect(body.data.payments).toEqual([
        expect.objectContaining({
          status: PAYMENT_STATUSES.PAID,
          needsManualRefund: true,
        }),
      ]);
    });

    it('flags no refund on a card-to-card order cancelled before its confirm', async () => {
      const order = await seedOrder(
        ORDER_STATUSES.PROCESSING,
        PAYMENT_METHODS.COD,
      );
      asAdmin();
      const { body } = await parse<{
        payments: { needsManualRefund: boolean }[];
      }>(
        await json(apiAdminOrderTransitionsPath(order.id), 'POST', {
          to: ORDER_STATUSES.CANCELLED,
          reason: 'رسید معتبر نبود',
        }),
      );
      if (body.status !== 'success') throw new Error('expected success');
      expect(body.data.payments.map((p) => p.needsManualRefund)).toEqual([
        false,
      ]);
    });

    it('refuses to ship an unconfirmed card-to-card order (400), then ships it once confirmed', async () => {
      const order = await seedOrder(
        ORDER_STATUSES.PROCESSING,
        PAYMENT_METHODS.COD,
      );
      asAdmin();
      const ship = () =>
        json(apiAdminOrderTransitionsPath(order.id), 'POST', {
          to: ORDER_STATUSES.SHIPPED,
          trackingCode: '123456789012345678901234',
        });

      expect((await ship()).status).toBe(400);
      expect((await confirm(order.id)).status).toBe(200);
      expect((await ship()).status).toBe(200);
    });
  });
});
