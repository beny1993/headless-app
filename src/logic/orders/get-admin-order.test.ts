// Pins the admin read's two derived answers, with its three DAOs mocked at the
// module edge: the manual-refund flag on each payment (the gateway's own flag
// first, then a paid payment on a cancelled order) and the admin's allowed
// actions, taken from the order's stage with its payments. The raw gateway
// blob never leaves the projection.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderWithItems, Payment } from '@/db/schema/orders';
import { DELIVERY_METHODS } from '@/lib/orders/delivery-method';
import {
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type OrderStatus,
  type PaymentStatus,
} from '@/lib/orders/order-status';
import { getAdminOrder } from './get-admin-order';

const { getById, listPayments, listReceipts } = vi.hoisted(() => ({
  getById: vi.fn(),
  listPayments: vi.fn(),
  listReceipts: vi.fn(),
}));
vi.mock('@/db/dao/OrderDao', () => ({ OrderDao: { getById } }));
vi.mock('@/db/dao/PaymentDao', () => ({
  PaymentDao: { listByOrder: listPayments },
}));
vi.mock('@/db/dao/ReceiptDao', () => ({
  ReceiptDao: { listByOrder: listReceipts },
}));

const ORDER_ID = '00000000-0000-4000-8000-000000000001';
const AT = new Date('2026-12-01T10:00:00Z');

const order = (
  status: OrderStatus,
  paymentMethod: OrderWithItems['paymentMethod'] = PAYMENT_METHODS.ZARINPAL,
) =>
  ({
    id: ORDER_ID,
    status,
    paymentMethod,
    deliveryMethod: DELIVERY_METHODS.POST,
    items: [],
  }) as unknown as OrderWithItems;

const payment = (
  status: PaymentStatus,
  gatewayResponse: unknown = null,
  method: Payment['method'] = PAYMENT_METHODS.ZARINPAL,
): Payment => ({
  id: '00000000-0000-4000-8000-0000000000aa',
  orderId: ORDER_ID,
  method,
  status,
  amount: 120_000,
  authority:
    method === PAYMENT_METHODS.ZARINPAL ? 'A0000000000000000001' : null,
  refId: status === PAYMENT_STATUSES.PAID ? '12345' : null,
  cardPan: null,
  gatewayResponse,
  failureReason: null,
  paidAt: status === PAYMENT_STATUSES.PAID ? AT : null,
  createdAt: AT,
  updatedAt: AT,
});

const read = async (o: OrderWithItems, ...payments: Payment[]) => {
  getById.mockResolvedValue(o);
  listPayments.mockResolvedValue(payments);
  return (await getAdminOrder(ORDER_ID))!;
};

beforeEach(() => {
  listReceipts.mockResolvedValue([]);
});

describe('getAdminOrder', () => {
  it('is null for no such order, and reads nothing else', async () => {
    getById.mockResolvedValue(null);
    expect(await getAdminOrder(ORDER_ID)).toBeNull();
    expect(listPayments).not.toHaveBeenCalled();
    expect(listReceipts).not.toHaveBeenCalled();
  });

  it('never carries the raw gateway response', async () => {
    const { payments } = await read(
      order(ORDER_STATUSES.PAID),
      payment(PAYMENT_STATUSES.PAID, { code: 100, secret: 'x' }),
    );
    expect(payments[0]).not.toHaveProperty('gatewayResponse');
  });
});

describe('getAdminOrder: the manual refund flag', () => {
  const refundOf = async (
    status: OrderStatus,
    paymentStatus: PaymentStatus,
    gatewayResponse: unknown = null,
  ) => {
    const { payments } = await read(
      order(status),
      payment(paymentStatus, gatewayResponse),
    );
    const [{ needsManualRefund, manualRefund }] = payments;
    return { needsManualRefund, manualRefund };
  };
  const LATE = { needsManualRefund: true, manualRefund: 'late_payment' };
  const AFTER = {
    needsManualRefund: true,
    manualRefund: 'cancelled_after_payment',
  };
  const NO = { needsManualRefund: false, manualRefund: null };

  it.each<
    [string, OrderStatus, PaymentStatus, unknown, typeof NO | typeof LATE]
  >([
    // The gateway's flag: money settled for an order already gone.
    [
      'the gateway flag on a failed order',
      ORDER_STATUSES.FAILED,
      PAYMENT_STATUSES.PAID,
      { needsManualRefund: true },
      LATE,
    ],
    [
      'the gateway flag wins on a cancelled order',
      ORDER_STATUSES.CANCELLED,
      PAYMENT_STATUSES.PAID,
      { needsManualRefund: true },
      LATE,
    ],
    [
      'the gateway flag on a pending payment',
      ORDER_STATUSES.CANCELLED,
      PAYMENT_STATUSES.PENDING,
      { needsManualRefund: true },
      LATE,
    ],
    // A paid payment whose order was cancelled afterwards.
    [
      'a paid payment on a cancelled order',
      ORDER_STATUSES.CANCELLED,
      PAYMENT_STATUSES.PAID,
      null,
      AFTER,
    ],
    [
      'a gateway flag of false on a cancelled paid order',
      ORDER_STATUSES.CANCELLED,
      PAYMENT_STATUSES.PAID,
      { needsManualRefund: false },
      AFTER,
    ],
    [
      'a pending payment on a cancelled order',
      ORDER_STATUSES.CANCELLED,
      PAYMENT_STATUSES.PENDING,
      null,
      NO,
    ],
    [
      'a failed payment on a cancelled order',
      ORDER_STATUSES.CANCELLED,
      PAYMENT_STATUSES.FAILED,
      null,
      NO,
    ],
    [
      'a paid payment on a processing order',
      ORDER_STATUSES.PROCESSING,
      PAYMENT_STATUSES.PAID,
      null,
      NO,
    ],
    [
      'a paid payment on a delivered order',
      ORDER_STATUSES.DELIVERED,
      PAYMENT_STATUSES.PAID,
      null,
      NO,
    ],
    [
      'a paid payment on a failed order, no flag',
      ORDER_STATUSES.FAILED,
      PAYMENT_STATUSES.PAID,
      null,
      NO,
    ],
    // A malformed blob never throws and never invents a refund.
    [
      'a flag that is not a boolean',
      ORDER_STATUSES.PROCESSING,
      PAYMENT_STATUSES.PAID,
      { needsManualRefund: 'yes' },
      NO,
    ],
    [
      'a blob that is not an object',
      ORDER_STATUSES.PROCESSING,
      PAYMENT_STATUSES.PAID,
      'oops',
      NO,
    ],
    [
      'a blob that is an array',
      ORDER_STATUSES.PROCESSING,
      PAYMENT_STATUSES.PAID,
      [true],
      NO,
    ],
    [
      'no blob at all',
      ORDER_STATUSES.PROCESSING,
      PAYMENT_STATUSES.PAID,
      undefined,
      NO,
    ],
  ])('%s', async (_label, status, paymentStatus, blob, expected) => {
    expect(await refundOf(status, paymentStatus, blob)).toEqual(expected);
  });

  it('flags each payment on its own', async () => {
    const { payments } = await read(
      order(ORDER_STATUSES.CANCELLED),
      payment(PAYMENT_STATUSES.FAILED),
      payment(PAYMENT_STATUSES.PAID),
    );
    expect(payments.map((p) => p.manualRefund)).toEqual([
      null,
      'cancelled_after_payment',
    ]);
  });
});

describe('getAdminOrder: the allowed actions', () => {
  it('offers «تأیید پرداخت» and no shipping while the transfer is unconfirmed', async () => {
    const { actions } = await read(
      order(ORDER_STATUSES.PROCESSING, PAYMENT_METHODS.COD),
      payment(PAYMENT_STATUSES.PENDING, null, PAYMENT_METHODS.COD),
    );
    expect(actions).toEqual({
      moves: [{ to: ORDER_STATUSES.CANCELLED, asks: 'reason' }],
      confirmPayment: true,
    });
  });

  it('reads the confirm off the payments: a paid transfer ships', async () => {
    const { actions } = await read(
      order(ORDER_STATUSES.PROCESSING, PAYMENT_METHODS.COD),
      payment(PAYMENT_STATUSES.PAID, null, PAYMENT_METHODS.COD),
    );
    expect(actions).toEqual({
      moves: [
        { to: ORDER_STATUSES.SHIPPED, asks: 'trackingCode' },
        { to: ORDER_STATUSES.CANCELLED, asks: 'reason' },
      ],
      confirmPayment: false,
    });
  });

  it('offers nothing on a terminal order', async () => {
    const { actions } = await read(
      order(ORDER_STATUSES.CANCELLED),
      payment(PAYMENT_STATUSES.PAID),
    );
    expect(actions).toEqual({ moves: [], confirmPayment: false });
  });
});
