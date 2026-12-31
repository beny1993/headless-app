import { describe, expect, it } from 'vitest';
import { formatJalaliDateTime } from '@/lib/format';
import {
  isShopperCancellable,
  ORDER_STATUS_VALUES,
  ORDER_STATUSES,
  PAYMENT_METHOD_VALUES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
} from '@/lib/orders/order-status';
import { DELIVERY_METHODS } from '@/lib/orders/delivery-method';
import { orderStageBadge } from '@/lib/orders/order-status-display';
import {
  cancellationNote,
  REFUND_SENTENCE,
  resultCopy,
  resultView,
  shopperOrderView,
} from './result-view';

describe('resultView', () => {
  it('maps paid and processing to the success view without a retry', () => {
    for (const status of [
      ORDER_STATUSES.PAID,
      ORDER_STATUSES.PROCESSING,
    ] as const) {
      expect(resultView(status)).toEqual({ kind: 'success', showRetry: false });
    }
  });

  it('maps a card-to-card order still waiting for its receipt to the pending view, with no retry', () => {
    // Its screenshot failed to store after the order was placed: not accepted
    // yet, so never the success view — and nothing for a gateway to retry.
    expect(resultView(ORDER_STATUSES.AWAITING_RECEIPT)).toEqual({
      kind: 'pending',
      showRetry: false,
    });
  });

  it('maps shipped and delivered to the success view (a live/completed order)', () => {
    for (const status of [
      ORDER_STATUSES.SHIPPED,
      ORDER_STATUSES.DELIVERED,
    ] as const) {
      expect(resultView(status)).toEqual({ kind: 'success', showRetry: false });
    }
  });

  it('maps pending_payment to the pending view WITH a retry button', () => {
    expect(resultView(ORDER_STATUSES.PENDING_PAYMENT)).toEqual({
      kind: 'pending',
      showRetry: true,
    });
  });

  it('maps failed and cancelled to the failed view without a retry', () => {
    for (const status of [
      ORDER_STATUSES.FAILED,
      ORDER_STATUSES.CANCELLED,
    ] as const) {
      expect(resultView(status)).toEqual({ kind: 'failed', showRetry: false });
    }
  });

  it('covers every order status (no status falls through)', () => {
    for (const status of ORDER_STATUS_VALUES) {
      const view = resultView(status);
      expect(['success', 'pending', 'failed']).toContain(view.kind);
      // Retry is offered on exactly one status.
      expect(view.showRetry).toBe(status === ORDER_STATUSES.PENDING_PAYMENT);
    }
  });
});

describe('resultCopy — card to card', () => {
  const cod = (
    status: OrderStatus,
    cancellationReason: string | null = null,
    receiptCount = 1,
  ) =>
    resultCopy(
      {
        status,
        paymentMethod: PAYMENT_METHODS.COD,
        deliveryMethod: DELIVERY_METHODS.POST,
        isPaid: false,
        cancellationReason,
      },
      receiptCount,
    );

  it('says a waiting order is not accepted yet, and how long its screenshot has', () => {
    // The screenshot did not arrive: the page must not read as an accepted
    // order (Benyamin, 2026-10-02). «ارسال رسید» under this copy leads back to
    // the checkout's retry; the wait is the sweep's own.
    const copy = cod(ORDER_STATUSES.AWAITING_RECEIPT, null, 0);
    expect(copy).toEqual({
      kind: 'pending',
      title: 'سفارش هنوز پذیرفته نشده است',
      sub: 'رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.',
    });
    expect(copy.title).not.toBe('سفارش ثبت شد!');
  });

  it('says the receipt arrived and the order is accepted once it is processing', () => {
    expect(cod(ORDER_STATUSES.PROCESSING)).toEqual({
      kind: 'success',
      title: 'سفارش ثبت شد!',
      sub: 'رسید دریافت شد و سفارش پذیرفته شد؛ پس از بررسی رسید، ارسال می‌شود.',
    });
  });

  it('never claims a receipt arrived for an order accepted without one', () => {
    // Accepted by hand (a receipt sent by DM), or processing from before
    // receipts existed.
    expect(cod(ORDER_STATUSES.PROCESSING, null, 0).sub).toBe(
      'سفارش پذیرفته شد.',
    );
  });

  it.each([ORDER_STATUSES.SHIPPED, ORDER_STATUSES.DELIVERED])(
    'promises no review still to come once the order is %s',
    (status) => {
      expect(cod(status).sub).toBe('سفارش پذیرفته شد.');
    },
  );

  it('tells a cancelled shopper why and how to get a transfer back — never that nothing was taken', () => {
    // «مبلغی از حساب شما کسر نشده است» is false for someone who transferred
    // and was turned down.
    const copy = cod(ORDER_STATUSES.CANCELLED, 'مبلغ رسید با سفارش نمی‌خواند');
    expect(copy).toEqual({
      kind: 'failed',
      title: 'سفارش لغو شد',
      sub: 'دلیل: مبلغ رسید با سفارش نمی‌خواند. اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.',
    });
    expect(copy.sub).not.toContain('کسر نشده');
  });

  it('still points to the refund when an older cancellation carries no reason', () => {
    expect(cod(ORDER_STATUSES.CANCELLED).sub).toBe(
      'اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.',
    );
  });
});

describe('resultCopy — Zarinpal, unchanged', () => {
  const zarinpal = (status: OrderStatus) =>
    resultCopy(
      {
        status,
        paymentMethod: PAYMENT_METHODS.ZARINPAL,
        deliveryMethod: DELIVERY_METHODS.POST,
        isPaid: status === ORDER_STATUSES.PAID,
        cancellationReason: null,
      },
      0,
    );

  it('reads a settled payment as a success', () => {
    expect(zarinpal(ORDER_STATUSES.PAID)).toMatchObject({
      kind: 'success',
      title: 'پرداخت موفق بود!',
    });
  });

  it('keeps the gateway wording for an unsettled one', () => {
    expect(zarinpal(ORDER_STATUSES.PENDING_PAYMENT)).toMatchObject({
      kind: 'pending',
      title: 'در انتظار تایید پرداخت',
    });
  });

  it('keeps «nothing was taken» for a payment that never completed', () => {
    expect(zarinpal(ORDER_STATUSES.FAILED)).toMatchObject({
      kind: 'failed',
      title: 'پرداخت ناموفق یا منقضی شد',
    });
    expect(zarinpal(ORDER_STATUSES.FAILED).sub).toContain('کسر نشده');
  });
});

describe('cancellationNote', () => {
  it('gives the reason alone for a gateway order — no transfer to refund', () => {
    expect(
      cancellationNote({
        paymentMethod: PAYMENT_METHODS.ZARINPAL,
        cancellationReason: 'ناموجود شد',
      }),
    ).toBe('دلیل: ناموجود شد.');
  });

  it('says nothing more for a gateway order cancelled without one', () => {
    expect(
      cancellationNote({
        paymentMethod: PAYMENT_METHODS.ZARINPAL,
        cancellationReason: null,
      }),
    ).toBe('');
  });

  it('does not double a full stop the admin typed', () => {
    expect(
      cancellationNote({
        paymentMethod: PAYMENT_METHODS.ZARINPAL,
        cancellationReason: 'ناموجود شد.',
      }),
    ).toBe('دلیل: ناموجود شد.');
  });
});

describe('shopperOrderView — what both shopper order pages show', () => {
  const PAID = PAYMENT_STATUSES.PAID;
  const PENDING = PAYMENT_STATUSES.PENDING;
  const FAILED = PAYMENT_STATUSES.FAILED;
  const view = (
    status: OrderStatus,
    {
      paymentMethod = PAYMENT_METHODS.COD,
      payments = [PENDING],
      receipts = 0,
      cancellationReason = null,
    }: {
      paymentMethod?: PaymentMethod;
      payments?: PaymentStatus[];
      receipts?: number;
      cancellationReason?: string | null;
    } = {},
  ) =>
    shopperOrderView({
      status,
      paymentMethod,
      deliveryMethod: DELIVERY_METHODS.POST,
      cancellationReason,
      payments: payments.map((paymentStatus, index) => ({
        status: paymentStatus,
        reference: `ref-${index}`,
      })),
      receipts: Array.from({ length: receipts }, (_, index) => ({
        id: `receipt-${index}`,
        createdAt: new Date(`2026-10-02T09:3${index}:00.000Z`),
      })),
    });

  it('sends a waiting card-to-card order back to the checkout for its receipt, with the support number', () => {
    const waiting = view(ORDER_STATUSES.AWAITING_RECEIPT);
    expect(waiting).toMatchObject({
      sendReceipt: true,
      retry: false,
      support: true,
      receipts: [],
    });
    expect(waiting.copy.title).toBe('سفارش هنوز پذیرفته نشده است');
  });

  it('asks for «ارسال رسید» on exactly the order still waiting for its receipt', () => {
    for (const status of ORDER_STATUS_VALUES) {
      expect(view(status).sendReceipt).toBe(
        status === ORDER_STATUSES.AWAITING_RECEIPT,
      );
    }
  });

  it('offers a payment retry on exactly an unpaid gateway order', () => {
    for (const status of ORDER_STATUS_VALUES) {
      expect(
        view(status, { paymentMethod: PAYMENT_METHODS.ZARINPAL }).retry,
      ).toBe(status === ORDER_STATUSES.PENDING_PAYMENT);
    }
  });

  it('offers «لغو سفارش» on exactly the orders the server lets the shopper cancel', () => {
    for (const status of ORDER_STATUS_VALUES) {
      expect(view(status).cancel).toBe(isShopperCancellable(status));
    }
    expect(view(ORDER_STATUSES.AWAITING_RECEIPT).cancel).toBe(true);
    expect(view(ORDER_STATUSES.PENDING_PAYMENT).cancel).toBe(true);
    expect(view(ORDER_STATUSES.PROCESSING).cancel).toBe(false);
  });

  it('dates the receipts the checkout uploaded, oldest first', () => {
    const accepted = view(ORDER_STATUSES.PROCESSING, { receipts: 2 });
    expect(accepted.receipts).toEqual([
      {
        id: 'receipt-0',
        uploadedAt: formatJalaliDateTime(new Date('2026-10-02T09:30:00.000Z')),
      },
      {
        id: 'receipt-1',
        uploadedAt: formatJalaliDateTime(new Date('2026-10-02T09:31:00.000Z')),
      },
    ]);
    expect(accepted.copy.sub).toBe(
      'رسید دریافت شد و سفارش پذیرفته شد؛ پس از بررسی رسید، ارسال می‌شود.',
    );
  });

  it('reads the badge and the copy off the stage: a confirmed transfer is paid', () => {
    const confirmed = view(ORDER_STATUSES.PROCESSING, {
      payments: [PAID],
      receipts: 1,
    });
    expect(confirmed.stage.isPaid).toBe(true);
    expect(confirmed.badge).toEqual(orderStageBadge(confirmed.stage));
    expect(confirmed.copy.sub).toBe(
      'پرداخت شما تأیید شد و سفارش در حال آماده‌سازی است.',
    );
    expect(view(ORDER_STATUSES.PROCESSING).badge.label).toBe(
      'رسید دریافت شد، در انتظار بررسی',
    );
  });

  describe('a cancelled order (the account page banner)', () => {
    it('gives a card-to-card shopper the reason, the way back to a transfer, and the support number', () => {
      expect(
        view(ORDER_STATUSES.CANCELLED, { cancellationReason: 'ناموجود شد' })
          .cancelled,
      ).toEqual({
        note: `دلیل: ناموجود شد. ${REFUND_SENTENCE}`,
        refund: true,
      });
    });

    it('gives a gateway shopper the reason alone, with no support number', () => {
      expect(
        view(ORDER_STATUSES.CANCELLED, {
          paymentMethod: PAYMENT_METHODS.ZARINPAL,
          cancellationReason: 'ناموجود شد',
        }).cancelled,
      ).toEqual({ note: 'دلیل: ناموجود شد.', refund: false });
    });

    it('has no banner for any other status', () => {
      for (const status of ORDER_STATUS_VALUES) {
        if (status === ORDER_STATUSES.CANCELLED) continue;
        expect(view(status).cancelled).toBeNull();
      }
    });
  });

  it('puts the support number under the result page of every order not placed and live', () => {
    for (const status of ORDER_STATUS_VALUES) {
      for (const paymentMethod of PAYMENT_METHOD_VALUES) {
        expect(view(status, { paymentMethod }).support).toBe(
          resultView(status).kind !== 'success',
        );
      }
    }
  });

  describe('the payment line (the account page)', () => {
    it('shows the settled payment over later attempts', () => {
      expect(
        view(ORDER_STATUSES.PAID, {
          paymentMethod: PAYMENT_METHODS.ZARINPAL,
          payments: [FAILED, PAID, FAILED],
        }).payment,
      ).toEqual({ status: PAID, reference: 'ref-1' });
    });

    it('shows the latest attempt while none has settled', () => {
      expect(
        view(ORDER_STATUSES.PENDING_PAYMENT, {
          paymentMethod: PAYMENT_METHODS.ZARINPAL,
          payments: [FAILED, PENDING],
        }).payment,
      ).toEqual({ status: PENDING, reference: 'ref-1' });
    });

    it('shows none for an order with no payment row', () => {
      expect(view(ORDER_STATUSES.FAILED, { payments: [] }).payment).toBe(
        undefined,
      );
    });
  });
});
