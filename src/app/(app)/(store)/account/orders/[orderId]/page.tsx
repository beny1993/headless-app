import type { Metadata } from 'next';
import { OrderNumber } from '@/components/order-number';
import Link from 'next/link';
import { ChevronRight, Clock, XCircle } from 'lucide-react';
import { loadOwnedOrder } from '@/features/checkout/load-owned-order';
import {
  OrderSummary,
  toSummaryLines,
} from '@/features/checkout/order-summary';
import { ReceiptBox } from '@/features/checkout/receipt-box';
import { CancelOrderButton } from '@/features/checkout/cancel-order-button';
import { RetryPaymentButton } from '@/features/checkout/retry-payment-button';
import { SupportLine } from '@/features/checkout/support-line';
import { TrackingCode } from '@/features/checkout/tracking-code';
import { shopperOrderView } from '@/lib/checkout/result-view';
import {
  accountOrderPath,
  checkoutResumePath,
  PATHS,
} from '@/lib/constant/paths';
import { formatJalali, toPersianDigits } from '@/lib/format';
import {
  COURIER_NOTE,
  DELIVERY_METHODS,
  DELIVERY_METHOD_LABELS,
} from '@/lib/orders/delivery-method';
import { PAYMENT_METHOD_LABELS } from '@/lib/orders/order-status';
import { paymentStatusBadge } from '@/lib/orders/order-status-display';
import {
  CUSTOMER_NOTE_LABEL,
  CustomerNoteText,
} from '@/features/checkout/customer-note';

export const metadata: Metadata = { title: 'جزئیات سفارش' };

/**
 * One of the customer's own orders, in full: snapshotted items and totals, the
 * delivery address, and the payment method/status — plus a "pay now" banner while
 * the order is still `pending_payment`, a «not accepted yet» banner while a
 * card-to-card order still waits for its receipt, «لغو سفارش» while the order
 * is open, the receipt once it is in, and the reason once it is cancelled —
 * with the support number wherever a banner sends the shopper to support.
 *
 * A server component, owner-scoped by the session id through `getOwnedOrder`: a
 * missing order and one that belongs to someone else are the same `notFound()`,
 * so the page never confirms another customer's order exists. Keyed on the uuid
 * `id`, never the enumerable `order_no`. `getOwnedOrder` already returns the SAFE
 * payment projection (no gateway secrets), so nothing sensitive can render here.
 */
export default async function Page({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const order = await loadOwnedOrder((await params).orderId, accountOrderPath);

  // Every rule about what the shopper sees is the view's; this page lays it out.
  const view = shopperOrderView(order);
  const { badge, payment } = view;

  return (
    <main className="min-h-screen pt-4">
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-8">
        <Link
          href={PATHS.ACCOUNT}
          className="text-muted-foreground hover:text-foreground mb-5 flex items-center gap-2 text-sm"
          data-umami-event="account-order-back"
        >
          <ChevronRight size={14} aria-hidden="true" /> بازگشت به سفارش‌ها
        </Link>

        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <span
            className={`rounded-full px-3 py-1.5 text-xs font-medium ${badge.badge}`}
          >
            {badge.label}
          </span>
          <div className="text-end">
            <h1 className="text-xl font-bold">
              سفارش <OrderNumber orderNo={order.orderNo} />
            </h1>
            <p className="text-muted-foreground text-sm">
              {formatJalali(order.createdAt)}
            </p>
          </div>
        </div>

        {/* Text and button share a row from `sm` up. On a phone the button
            goes under the text, centred by its own wrapper as on the result
            page: beside the button, the text had a column one word wide. */}
        {view.retry && (
          <div className="bg-warning-soft border-warning/30 mb-5 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-start">
            <div className="flex min-w-0 items-start gap-3 sm:flex-1">
              <Clock
                size={18}
                className="text-warning mt-0.5 shrink-0"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">
                  این سفارش هنوز پرداخت نشده است
                </p>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  اقلام برایت نگه داشته شده‌اند؛ می‌توانی همین حالا پرداخت را
                  کامل کنی.
                </p>
              </div>
            </div>
            <RetryPaymentButton orderId={order.id} />
          </div>
        )}

        {/* A card-to-card order whose receipt never arrived: the result
            page's own words, so the two pages cannot disagree about whether
            it was accepted. */}
        {view.sendReceipt && (
          <div className="bg-warning-soft border-warning/30 mb-5 flex items-start gap-3 rounded-2xl border p-4">
            <Clock
              size={18}
              className="text-warning mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{view.copy.title}</p>
              <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
                {view.copy.sub}
              </p>
              {/* Back to the one place a receipt is sent: the checkout's retry. */}
              <Link
                href={checkoutResumePath(order.id)}
                className="bg-brand hover:bg-brand-hover text-brand-foreground mt-3 inline-flex min-h-11 items-center rounded-xl px-4 text-sm font-bold transition-colors"
                data-umami-event="account-order-send-receipt"
              >
                ارسال رسید
              </Link>
              <SupportLine className="mt-1" />
            </div>
          </div>
        )}

        {/* An open order — the kind checkout's open-order cap counts — is the
            shopper's to cancel. */}
        {view.cancel && <CancelOrderButton orderId={order.id} />}

        {view.cancelled && (
          <div className="bg-destructive-soft border-destructive/30 mb-5 flex items-start gap-3 rounded-2xl border p-4">
            <XCircle
              size={18}
              className="text-destructive mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">این سفارش لغو شد.</p>
              {view.cancelled.note && (
                <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed wrap-anywhere">
                  {view.cancelled.note}
                </p>
              )}
              {/* A card-to-card note sends a shopper who paid to support. */}
              {view.cancelled.refund && <SupportLine className="mt-1" />}
            </div>
          </div>
        )}

        {/* Set once a post order is handed to the post; a courier order and
            one not shipped yet have none, and show nothing here. */}
        {order.trackingCode && <TrackingCode code={order.trackingCode} />}

        {/* The receipt the checkout uploaded, once it is in. Nothing to
            upload or pay with here: the checkout's screenshot is the one way
            a receipt arrives. */}
        <ReceiptBox
          orderId={order.id}
          stage={view.stage}
          receipts={view.receipts}
          eventPrefix="account-order"
        />

        <div className="bg-card border-border mb-5 rounded-2xl border p-5">
          <h2 className="mb-3 font-bold">اقلام سفارش</h2>
          <OrderSummary
            lines={toSummaryLines(order.items)}
            subtotal={order.subtotal}
            discount={order.discount}
            shippingFee={order.shippingFee}
            total={order.total}
            deliveryMethod={order.deliveryMethod}
          />
        </div>

        {order.customerNote && (
          <div className="bg-card border-border mb-5 rounded-2xl border p-5">
            <h2 className="mb-3 font-bold">{CUSTOMER_NOTE_LABEL}</h2>
            <CustomerNoteText
              note={order.customerNote}
              className="text-muted-foreground"
            />
          </div>
        )}

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div className="bg-card border-border rounded-2xl border p-5">
            <h2 className="mb-3 font-bold">آدرس تحویل</h2>
            <p className="mb-1 text-sm font-medium">{order.provinceName}</p>
            <p className="text-muted-foreground text-sm leading-relaxed">
              روش ارسال: {DELIVERY_METHOD_LABELS[order.deliveryMethod]}
            </p>
            {order.deliveryMethod === DELIVERY_METHODS.COURIER && (
              <p className="text-muted-foreground text-xs leading-relaxed">
                {COURIER_NOTE}
              </p>
            )}
            <p className="text-muted-foreground text-sm leading-relaxed">
              {order.recipientName} · {order.city}
            </p>
            <p className="text-muted-foreground text-sm leading-relaxed">
              {order.addressLine}
            </p>
            {order.postalCode && (
              <p className="text-muted-foreground mt-1 text-sm">
                کد پستی: {toPersianDigits(order.postalCode)}
              </p>
            )}
          </div>

          <div className="bg-card border-border rounded-2xl border p-5">
            <h2 className="mb-3 font-bold">پرداخت</h2>
            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium">
                  {PAYMENT_METHOD_LABELS[order.paymentMethod]}
                </span>
                <span className="text-muted-foreground">روش</span>
              </div>
              {payment && (
                <div className="flex items-center justify-between gap-3">
                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-medium ${paymentStatusBadge(payment.status).badge}`}
                  >
                    {paymentStatusBadge(payment.status).label}
                  </span>
                  <span className="text-muted-foreground">وضعیت پرداخت</span>
                </div>
              )}
              {/* Read out to support as is: ASCII, never Persian-digit folded. */}
              {payment?.reference && (
                <div className="flex items-center justify-between gap-3">
                  <span dir="ltr" className="font-mono font-medium select-all">
                    {payment.reference}
                  </span>
                  <span className="text-muted-foreground">شناسه پرداخت</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
