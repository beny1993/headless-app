// Pins the admin order detail: a malformed or unknown id is a 404 before or
// instead of a read; the status control renders the order's allowed actions
// as the read handed them over, with no rule of the page's own; the refund
// banner says which refund is owed; and the order's own facts (items, totals,
// the cancel reason, the tracking code) show. Renders for real with its read
// and the admin guard mocked at the module edge.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatToman } from '@/lib/format';
import { adminActions } from '@/lib/orders/admin-actions';
import {
  COURIER_FEE_TEXT,
  DELIVERY_METHODS,
} from '@/lib/orders/delivery-method';
import {
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} from '@/lib/orders/order-status';
import type { AdminOrder, AdminPayment } from '@/logic/orders/get-admin-order';
import AdminOrderDetailPage from './page';

const { getAdminOrder } = vi.hoisted(() => ({ getAdminOrder: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireAdmin: vi.fn() }));
vi.mock('@/logic/orders/get-admin-order', () => ({ getAdminOrder }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));

const ID = '00000000-0000-4000-8000-000000000001';
const AT = new Date('2026-12-01T10:00:00Z');

const PAYMENT: AdminPayment = {
  method: PAYMENT_METHODS.COD,
  status: PAYMENT_STATUSES.PENDING,
  amount: 245_000,
  authority: null,
  refId: null,
  reference: '1234567890',
  cardPan: null,
  failureReason: null,
  needsManualRefund: false,
  manualRefund: null,
  paidAt: null,
  createdAt: AT,
};

/** A card-to-card post order its receipt accepted, transfer unconfirmed. */
const ORDER: AdminOrder = {
  id: ID,
  orderNo: 482_915,
  userId: 'aB3dE5gH7jK9mN1pQ3sT5vX7zA9cD1f',
  status: ORDER_STATUSES.PROCESSING,
  paymentMethod: PAYMENT_METHODS.COD,
  deliveryMethod: DELIVERY_METHODS.POST,
  subtotal: 200_000,
  shippingFee: 45_000,
  discount: 0,
  total: 245_000,
  discountCode: null,
  provinceId: 8,
  provinceName: 'تهران',
  recipientName: 'سارا محمدی',
  recipientPhone: '+989121234567',
  city: 'تهران',
  postalCode: '1234567890',
  addressLine: 'خیابان ولیعصر، پلاک ۱۲',
  idempotencyKey: null,
  cancellationReason: null,
  customerNote: null,
  trackingCode: null,
  createdAt: AT,
  updatedAt: AT,
  items: [
    {
      id: '00000000-0000-4000-8000-000000000101',
      orderId: ID,
      productId: '00000000-0000-4000-8000-000000000201',
      title: 'غذای خشک گربه',
      sku: 'CAT-DRY-2KG',
      unitPrice: 100_000,
      qty: 2,
      createdAt: AT,
    },
  ],
  payments: [PAYMENT],
  receipts: [],
  actions: adminActions({
    status: ORDER_STATUSES.PROCESSING,
    paymentMethod: PAYMENT_METHODS.COD,
    deliveryMethod: DELIVERY_METHODS.POST,
    isPaid: false,
  }),
};

beforeEach(() => {
  getAdminOrder.mockResolvedValue(ORDER);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderPage = async (id = ID) =>
  render(await AdminOrderDetailPage({ params: Promise.resolve({ id }) }));

const section = (heading: string) =>
  screen.getByRole('heading', { level: 2, name: heading }).closest('section')!;

/** The status control's buttons, by what each says. */
const controlButtons = () =>
  within(section('تغییر وضعیت'))
    .queryAllByRole('button')
    .map((button) => button.textContent?.trim());

describe('admin order detail: the id', () => {
  it.each([
    ['not a uuid', 'abc'],
    ['an order number', '482915'],
    ['a path', '../users'],
  ])('is a 404 for %s, before any read', async (_label, id) => {
    await expect(renderPage(id)).rejects.toThrow('NOT_FOUND');
    expect(getAdminOrder).not.toHaveBeenCalled();
  });

  it('is a 404 for an order that does not exist', async () => {
    getAdminOrder.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow('NOT_FOUND');
    expect(getAdminOrder).toHaveBeenCalledWith(ID);
  });
});

describe('admin order detail: the allowed actions', () => {
  it('offers «تأیید پرداخت» and a cancel, and no shipping, while the transfer is unconfirmed', async () => {
    await renderPage();
    expect(controlButtons()).toEqual(['تأیید پرداخت', 'لغو سفارش']);
  });

  it('offers shipping once the read says the transfer is confirmed', async () => {
    getAdminOrder.mockResolvedValue({
      ...ORDER,
      actions: adminActions({
        status: ORDER_STATUSES.PROCESSING,
        paymentMethod: PAYMENT_METHODS.COD,
        deliveryMethod: DELIVERY_METHODS.POST,
        isPaid: true,
      }),
    });
    await renderPage();
    expect(controlButtons()).toEqual([
      'تغییر به «تحویل پست داده شد»',
      'لغو سفارش',
    ]);
  });

  it('renders the actions it is handed, with no rule of its own', async () => {
    // The stage alone would offer «تأیید پرداخت»; the page shows the read's
    // actions, so the guard lives in one place.
    getAdminOrder.mockResolvedValue({
      ...ORDER,
      actions: {
        moves: [{ to: ORDER_STATUSES.CANCELLED, asks: 'reason' }],
        confirmPayment: false,
      },
    });
    await renderPage();
    expect(controlButtons()).toEqual(['لغو سفارش']);
  });

  it('says a terminal order has no next move', async () => {
    getAdminOrder.mockResolvedValue({
      ...ORDER,
      status: ORDER_STATUSES.DELIVERED,
      actions: { moves: [], confirmPayment: false },
    });
    await renderPage();
    expect(controlButtons()).toEqual([]);
    expect(section('تغییر وضعیت').textContent).toContain('تغییر دیگری ندارد');
  });
});

describe('admin order detail: the refund banner', () => {
  const banner = () => within(section('پرداخت')).queryByRole('alert');

  it('shows none when no refund is owed', async () => {
    await renderPage();
    expect(banner()).toBeNull();
  });

  it('asks for the refund of a payment whose order was then cancelled', async () => {
    getAdminOrder.mockResolvedValue({
      ...ORDER,
      status: ORDER_STATUSES.CANCELLED,
      cancellationReason: 'ناموجود شد',
      actions: { moves: [], confirmPayment: false },
      payments: [
        {
          ...PAYMENT,
          status: PAYMENT_STATUSES.PAID,
          paidAt: AT,
          needsManualRefund: true,
          manualRefund: 'cancelled_after_payment',
        },
      ],
    });
    await renderPage();
    expect(banner()?.textContent).toContain(
      'این سفارش بعد از دریافت پرداخت لغو شده است',
    );
    expect(screen.getByText('دلیل لغو: ناموجود شد')).toBeDefined();
  });

  it('asks for the refund of money settled for an order already gone', async () => {
    getAdminOrder.mockResolvedValue({
      ...ORDER,
      status: ORDER_STATUSES.FAILED,
      paymentMethod: PAYMENT_METHODS.ZARINPAL,
      actions: { moves: [], confirmPayment: false },
      payments: [
        {
          ...PAYMENT,
          method: PAYMENT_METHODS.ZARINPAL,
          status: PAYMENT_STATUSES.PAID,
          authority: 'A0000000000000000001',
          needsManualRefund: true,
          manualRefund: 'late_payment',
        },
      ],
    });
    await renderPage();
    expect(banner()?.textContent).toContain(
      'مبلغ دریافت شده اما به این سفارش تخصیص نیافته است',
    );
  });
});

describe('admin order detail: the order', () => {
  it('shows its items, its totals and its receipts', async () => {
    await renderPage();
    const items = section('اقلام سفارش');
    expect(within(items).getByText('غذای خشک گربه')).toBeDefined();
    expect(items.textContent).toContain(formatToman(245_000));
    expect(items.textContent).toContain(formatToman(45_000));
    expect(section('رسیدهای پرداخت')).toBeDefined();
  });

  it("shows a courier order's fee as paid to the courier, and no receipts for Zarinpal", async () => {
    getAdminOrder.mockResolvedValue({
      ...ORDER,
      paymentMethod: PAYMENT_METHODS.ZARINPAL,
      deliveryMethod: DELIVERY_METHODS.COURIER,
      shippingFee: 0,
    });
    await renderPage();
    expect(section('اقلام سفارش').textContent).toContain(COURIER_FEE_TEXT);
    expect(
      screen.queryByRole('heading', { level: 2, name: 'رسیدهای پرداخت' }),
    ).toBeNull();
  });

  it('shows the post tracking code as stored', async () => {
    getAdminOrder.mockResolvedValue({
      ...ORDER,
      status: ORDER_STATUSES.SHIPPED,
      trackingCode: 'RR123456789IR',
      actions: { moves: [], confirmPayment: false },
    });
    await renderPage();
    expect(section('آدرس تحویل').textContent).toContain('RR123456789IR');
  });
});
