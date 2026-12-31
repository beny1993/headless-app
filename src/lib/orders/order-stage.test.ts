import { describe, expect, it } from 'vitest';
import { resultCopy } from '@/lib/checkout/result-view';
import {
  DELIVERY_METHOD_VALUES,
  DELIVERY_METHODS,
} from '@/lib/orders/delivery-method';
import {
  ORDER_STATUS_VALUES,
  ORDER_STATUSES,
  PAYMENT_METHOD_VALUES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type PaymentStatus,
} from '@/lib/orders/order-status';
import { orderStageBadge } from '@/lib/orders/order-status-display';
import { receiptsLabel } from '@/lib/orders/receipt';
import {
  awaitsPaymentConfirmation,
  orderStage,
  takesPaymentConfirmation,
} from './order-stage';

// Every reading of one order's stage, for every status × payment method ×
// delivery × paid: the badge, the receipt pill, the admin's «تأیید پرداخت»
// guard and the shopper's result copy (with no receipt and with one). The one
// table each helper's paid case is pinned by — a change to what any of them
// reads off the stage changes a line here.
describe('orderStage', () => {
  const order = {
    status: ORDER_STATUSES.PROCESSING,
    paymentMethod: PAYMENT_METHODS.ZARINPAL,
    deliveryMethod: DELIVERY_METHODS.COURIER,
  };

  it("keeps the order's status and methods", () => {
    expect(orderStage({ ...order, payments: [] })).toEqual({
      ...order,
      isPaid: false,
    });
  });

  it('is paid only when some payment is paid', () => {
    const paid = (...statuses: PaymentStatus[]) =>
      orderStage({
        ...order,
        payments: statuses.map((status) => ({ status })),
      }).isPaid;
    expect(paid()).toBe(false);
    expect(paid(PAYMENT_STATUSES.FAILED, PAYMENT_STATUSES.PENDING)).toBe(false);
    expect(paid(PAYMENT_STATUSES.FAILED, PAYMENT_STATUSES.PAID)).toBe(true);
    expect(paid(PAYMENT_STATUSES.PAID)).toBe(true);
  });
});

// Benyamin's rules (2026-10-31), named so a re-approved snapshot cannot
// quietly break one.
describe('the money rules the table carries', () => {
  const stage = (
    paymentMethod: (typeof PAYMENT_METHOD_VALUES)[number],
    isPaid: boolean,
  ) => ({
    status: ORDER_STATUSES.PROCESSING,
    paymentMethod,
    deliveryMethod: DELIVERY_METHODS.POST,
    isPaid,
  });
  const CONFIRMED = 'پرداختی شما تأیید شد';

  it('never says the payment was confirmed for a processing order with no paid payment', () => {
    for (const method of PAYMENT_METHOD_VALUES) {
      expect(orderStageBadge(stage(method, false)).label).not.toBe(CONFIRMED);
      expect(orderStageBadge(stage(method, true)).label).toBe(CONFIRMED);
    }
  });

  it('holds shipping for «تأیید پرداخت» only on a processing card-to-card order not yet paid', () => {
    for (const status of ORDER_STATUS_VALUES) {
      for (const paymentMethod of PAYMENT_METHOD_VALUES) {
        for (const isPaid of [true, false]) {
          expect(
            awaitsPaymentConfirmation({
              status,
              paymentMethod,
              deliveryMethod: DELIVERY_METHODS.POST,
              isPaid,
            }),
          ).toBe(
            status === ORDER_STATUSES.PROCESSING &&
              paymentMethod === PAYMENT_METHODS.COD &&
              !isPaid,
          );
        }
      }
    }
  });

  it('takes «تأیید پرداخت» on a processing card-to-card order, paid or not', () => {
    for (const status of ORDER_STATUS_VALUES) {
      for (const paymentMethod of PAYMENT_METHOD_VALUES) {
        expect(takesPaymentConfirmation({ status, paymentMethod })).toBe(
          status === ORDER_STATUSES.PROCESSING &&
            paymentMethod === PAYMENT_METHODS.COD,
        );
      }
    }
  });

  it('keeps a confirmed transfer «تأیید شد» on an order cancelled afterwards', () => {
    const cancelled = {
      ...stage(PAYMENT_METHODS.COD, true),
      status: ORDER_STATUSES.CANCELLED,
    };
    expect(receiptsLabel(cancelled)).toBe('تأیید شد');
    expect(receiptsLabel({ ...cancelled, isPaid: false })).toBe('رد شده');
  });
});

describe('order stage readings', () => {
  it('reads every stage as the table says', () => {
    const lines: string[] = [];
    for (const status of ORDER_STATUS_VALUES) {
      for (const paymentMethod of PAYMENT_METHOD_VALUES) {
        for (const deliveryMethod of DELIVERY_METHOD_VALUES) {
          for (const isPaid of [true, false]) {
            const stage = { status, paymentMethod, deliveryMethod, isPaid };
            const badge = orderStageBadge(stage);
            const copy = (receiptCount: number) => {
              const { kind, title, sub } = resultCopy(
                { ...stage, cancellationReason: null },
                receiptCount,
              );
              return `${kind} «${title}» «${sub}»`;
            };
            lines.push(
              [
                `${status} ${paymentMethod} ${deliveryMethod} ${isPaid ? 'paid' : 'unpaid'}`,
                `badge «${badge.label}» ${badge.badge}`,
                `receipts «${receiptsLabel(stage)}»`,
                `confirm ${awaitsPaymentConfirmation(stage) ? 'yes' : 'no'}`,
                `copy0 ${copy(0)}`,
                `copy1 ${copy(1)}`,
              ].join(' | '),
            );
          }
        }
      }
    }
    expect(lines).toMatchInlineSnapshot(`
      [
        "pending_payment zarinpal post paid | badge «در انتظار پرداخت» bg-warning-soft text-warning | receipts «تأیید شد» | confirm no | copy0 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.» | copy1 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.»",
        "pending_payment zarinpal post unpaid | badge «در انتظار پرداخت» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.» | copy1 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.»",
        "pending_payment zarinpal courier paid | badge «در انتظار پرداخت» bg-warning-soft text-warning | receipts «تأیید شد» | confirm no | copy0 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.» | copy1 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.»",
        "pending_payment zarinpal courier unpaid | badge «در انتظار پرداخت» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.» | copy1 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.»",
        "pending_payment cod post paid | badge «در انتظار پرداخت» bg-warning-soft text-warning | receipts «تأیید شد» | confirm no | copy0 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.» | copy1 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.»",
        "pending_payment cod post unpaid | badge «در انتظار پرداخت» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.» | copy1 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.»",
        "pending_payment cod courier paid | badge «در انتظار پرداخت» bg-warning-soft text-warning | receipts «تأیید شد» | confirm no | copy0 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.» | copy1 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.»",
        "pending_payment cod courier unpaid | badge «در انتظار پرداخت» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.» | copy1 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.»",
        "awaiting_receipt zarinpal post paid | badge «در انتظار رسید واریز» bg-warning-soft text-warning | receipts «تأیید شد» | confirm no | copy0 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.» | copy1 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.»",
        "awaiting_receipt zarinpal post unpaid | badge «در انتظار رسید واریز» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.» | copy1 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.»",
        "awaiting_receipt zarinpal courier paid | badge «در انتظار رسید واریز» bg-warning-soft text-warning | receipts «تأیید شد» | confirm no | copy0 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.» | copy1 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.»",
        "awaiting_receipt zarinpal courier unpaid | badge «در انتظار رسید واریز» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.» | copy1 pending «در انتظار تایید پرداخت» «پرداخت این سفارش هنوز کامل نشده است. اگر مبلغ از حسابت کم شده تا ۷۲ ساعت تسویه می‌شود؛ در غیر این صورت می‌توانی دوباره برای پرداخت اقدام کنی.»",
        "awaiting_receipt cod post paid | badge «در انتظار رسید واریز» bg-warning-soft text-warning | receipts «تأیید شد» | confirm no | copy0 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.» | copy1 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.»",
        "awaiting_receipt cod post unpaid | badge «در انتظار رسید واریز» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.» | copy1 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.»",
        "awaiting_receipt cod courier paid | badge «در انتظار رسید واریز» bg-warning-soft text-warning | receipts «تأیید شد» | confirm no | copy0 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.» | copy1 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.»",
        "awaiting_receipt cod courier unpaid | badge «در انتظار رسید واریز» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.» | copy1 pending «سفارش هنوز پذیرفته نشده است» «رسید واریز به ما نرسید. تا ۳۰ دقیقه پس از ثبت، تصویر رسید را بفرست؛ وگرنه سفارش لغو می‌شود.»",
        "paid zarinpal post paid | badge «پرداخت شده» bg-info-soft text-info | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "paid zarinpal post unpaid | badge «پرداخت شده» bg-info-soft text-info | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "paid zarinpal courier paid | badge «پرداخت شده» bg-info-soft text-info | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "paid zarinpal courier unpaid | badge «پرداخت شده» bg-info-soft text-info | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "paid cod post paid | badge «پرداخت شده» bg-info-soft text-info | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "paid cod post unpaid | badge «پرداخت شده» bg-info-soft text-info | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "paid cod courier paid | badge «پرداخت شده» bg-info-soft text-info | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "paid cod courier unpaid | badge «پرداخت شده» bg-info-soft text-info | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "processing zarinpal post paid | badge «پرداختی شما تأیید شد» bg-tan-soft text-tan-strong | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "processing zarinpal post unpaid | badge «رسید دریافت شد، در انتظار بررسی» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "processing zarinpal courier paid | badge «پرداختی شما تأیید شد» bg-tan-soft text-tan-strong | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "processing zarinpal courier unpaid | badge «رسید دریافت شد، در انتظار بررسی» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "processing cod post paid | badge «پرداختی شما تأیید شد» bg-tan-soft text-tan-strong | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «پرداخت شما تأیید شد و سفارش در حال آماده‌سازی است.» | copy1 success «سفارش ثبت شد!» «پرداخت شما تأیید شد و سفارش در حال آماده‌سازی است.»",
        "processing cod post unpaid | badge «رسید دریافت شد، در انتظار بررسی» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm yes | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «رسید دریافت شد و سفارش پذیرفته شد؛ پس از بررسی رسید، ارسال می‌شود.»",
        "processing cod courier paid | badge «پرداختی شما تأیید شد» bg-tan-soft text-tan-strong | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «پرداخت شما تأیید شد و سفارش در حال آماده‌سازی است.» | copy1 success «سفارش ثبت شد!» «پرداخت شما تأیید شد و سفارش در حال آماده‌سازی است.»",
        "processing cod courier unpaid | badge «رسید دریافت شد، در انتظار بررسی» bg-warning-soft text-warning | receipts «دریافت شد؛ در حال بررسی» | confirm yes | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «رسید دریافت شد و سفارش پذیرفته شد؛ پس از بررسی رسید، ارسال می‌شود.»",
        "shipped zarinpal post paid | badge «تحویل پست داده شد» bg-accent-soft text-accent-hover | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "shipped zarinpal post unpaid | badge «تحویل پست داده شد» bg-accent-soft text-accent-hover | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "shipped zarinpal courier paid | badge «تحویل پیک داده شد» bg-accent-soft text-accent-hover | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "shipped zarinpal courier unpaid | badge «تحویل پیک داده شد» bg-accent-soft text-accent-hover | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "shipped cod post paid | badge «تحویل پست داده شد» bg-accent-soft text-accent-hover | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "shipped cod post unpaid | badge «تحویل پست داده شد» bg-accent-soft text-accent-hover | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "shipped cod courier paid | badge «تحویل پیک داده شد» bg-accent-soft text-accent-hover | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "shipped cod courier unpaid | badge «تحویل پیک داده شد» bg-accent-soft text-accent-hover | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "delivered zarinpal post paid | badge «تحویل شده» bg-success-soft text-success-strong | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "delivered zarinpal post unpaid | badge «تحویل شده» bg-success-soft text-success-strong | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "delivered zarinpal courier paid | badge «تحویل شده» bg-success-soft text-success-strong | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "delivered zarinpal courier unpaid | badge «تحویل شده» bg-success-soft text-success-strong | receipts «تأیید شد» | confirm no | copy0 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.» | copy1 success «پرداخت موفق بود!» «پرداخت شما با موفقیت تایید شد.»",
        "delivered cod post paid | badge «تحویل شده» bg-success-soft text-success-strong | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "delivered cod post unpaid | badge «تحویل شده» bg-success-soft text-success-strong | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "delivered cod courier paid | badge «تحویل شده» bg-success-soft text-success-strong | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "delivered cod courier unpaid | badge «تحویل شده» bg-success-soft text-success-strong | receipts «تأیید شد» | confirm no | copy0 success «سفارش ثبت شد!» «سفارش پذیرفته شد.» | copy1 success «سفارش ثبت شد!» «سفارش پذیرفته شد.»",
        "cancelled zarinpal post paid | badge «لغو شده» bg-destructive-soft text-destructive | receipts «تأیید شد» | confirm no | copy0 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.» | copy1 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.»",
        "cancelled zarinpal post unpaid | badge «لغو شده» bg-destructive-soft text-destructive | receipts «رد شده» | confirm no | copy0 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.» | copy1 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.»",
        "cancelled zarinpal courier paid | badge «لغو شده» bg-destructive-soft text-destructive | receipts «تأیید شد» | confirm no | copy0 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.» | copy1 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.»",
        "cancelled zarinpal courier unpaid | badge «لغو شده» bg-destructive-soft text-destructive | receipts «رد شده» | confirm no | copy0 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.» | copy1 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.»",
        "cancelled cod post paid | badge «لغو شده» bg-destructive-soft text-destructive | receipts «تأیید شد» | confirm no | copy0 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.» | copy1 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.»",
        "cancelled cod post unpaid | badge «لغو شده» bg-destructive-soft text-destructive | receipts «رد شده» | confirm no | copy0 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.» | copy1 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.»",
        "cancelled cod courier paid | badge «لغو شده» bg-destructive-soft text-destructive | receipts «تأیید شد» | confirm no | copy0 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.» | copy1 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.»",
        "cancelled cod courier unpaid | badge «لغو شده» bg-destructive-soft text-destructive | receipts «رد شده» | confirm no | copy0 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.» | copy1 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.»",
        "failed zarinpal post paid | badge «ناموفق» bg-muted text-muted-foreground | receipts «تأیید شد» | confirm no | copy0 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.» | copy1 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.»",
        "failed zarinpal post unpaid | badge «ناموفق» bg-muted text-muted-foreground | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.» | copy1 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.»",
        "failed zarinpal courier paid | badge «ناموفق» bg-muted text-muted-foreground | receipts «تأیید شد» | confirm no | copy0 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.» | copy1 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.»",
        "failed zarinpal courier unpaid | badge «ناموفق» bg-muted text-muted-foreground | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.» | copy1 failed «پرداخت ناموفق یا منقضی شد» «پرداخت این سفارش کامل نشد و مبلغی از حساب شما کسر نشده است. برای خرید می‌توانی دوباره اقدام کنی.»",
        "failed cod post paid | badge «ناموفق» bg-muted text-muted-foreground | receipts «تأیید شد» | confirm no | copy0 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.» | copy1 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.»",
        "failed cod post unpaid | badge «ناموفق» bg-muted text-muted-foreground | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.» | copy1 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.»",
        "failed cod courier paid | badge «ناموفق» bg-muted text-muted-foreground | receipts «تأیید شد» | confirm no | copy0 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.» | copy1 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.»",
        "failed cod courier unpaid | badge «ناموفق» bg-muted text-muted-foreground | receipts «دریافت شد؛ در حال بررسی» | confirm no | copy0 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.» | copy1 failed «سفارش لغو شد» «اگر مبلغی واریز کرده‌ای، برای بازگشت وجه با پشتیبانی تماس بگیر.»",
      ]
    `);
  });
});
