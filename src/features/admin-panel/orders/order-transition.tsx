'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { AlertCircle, Check, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { postData } from '@/lib/api-client';
import { reasonFrom } from '@/lib/checkout/field-errors';
import {
  apiAdminOrderConfirmPaymentPath,
  apiAdminOrderTransitionsPath,
} from '@/lib/constant/paths';
import type { AdminActions } from '@/lib/orders/admin-actions';
import {
  adminTransitionBodySchema,
  CANCELLATION_REASON_MAX,
  CANCELLATION_REASON_REQUIRED_MESSAGE,
  ORDER_STATUSES,
  type AdminTransitionBody,
  type OrderStatus,
} from '@/lib/orders/order-status';
import { type DeliveryMethod } from '@/lib/orders/delivery-method';
import { orderStatusBadge } from '@/lib/orders/order-status-display';
import {
  TRACKING_CODE_MAX,
  TRACKING_CODE_REQUIRED_MESSAGE,
} from '@/lib/orders/tracking';
import { cn } from '@/lib/utils';

/**
 * The admin's status-change control. It renders the order's `actions` prop —
 * `adminActions` of its stage, which `getAdminOrder` reads and `adminMoveOrder`
 * refuses by — and decides nothing itself: which moves are offered, which ask
 * for a field first, and whether «تأیید پرداخت» shows. `status` and
 * `deliveryMethod` only name things. There is deliberately NO local copy of
 * them: on success the control calls `router.refresh()` and the server
 * re-renders it with the order's new actions, which are the single source of
 * truth. (Local state derived from a prop that this component then changes is
 * exactly the state-sync bug class the component-test rule guards; keeping only
 * `busy` local avoids it; a refused transition is an error toast, not state.)
 *
 * `busy` is cleared in `finally`, not left set on success: `router.refresh()`
 * updates the server tree but PRESERVES this client component's state (it does
 * not remount), so a lingering `busy` would render the next status's buttons
 * disabled and strand the order. The brief enabled window before the refresh
 * lands is safe — a duplicate transition hits the CAS and answers 409.
 *
 * The server still rejects an illegal or stale transition (400/409); this only
 * shows what is *offered*. A terminal order offers nothing.
 *
 * A cancel needs a reason — the shopper reads it on their order — so the cancel
 * button opens a field instead of sending. The reason is checked against the
 * same `adminTransitionBodySchema` the route validates (the bidi and length
 * rules, a blank field read as no reason); the server's `reason_required` is
 * the rule, this is the courtesy.
 *
 * Shipping a post order works the same way: the button opens a field for the
 * post's tracking code, which the shopper reads on their order and in their
 * SMS. Checked against the same schema (Persian digits and spaces folded
 * away); the server's `tracking_required` is the rule. A courier order ships
 * on one tap, as before — there is no parcel to track.
 *
 * A card-to-card order whose transfer the admin has not confirmed yet
 * (`actions.confirmPayment`) offers «تأیید پرداخت» in place of shipping: the
 * shopper reads «پرداختی شما تأیید شد» only from that tap on, and the server
 * refuses to ship before it (`payment_unconfirmed`). Like a move, it ends in
 * `router.refresh()`, and the server's re-render drops the button.
 */
export function OrderTransition({
  orderId,
  status,
  deliveryMethod,
  actions,
}: {
  orderId: string;
  status: OrderStatus;
  deliveryMethod: DeliveryMethod;
  actions: AdminActions;
}) {
  const router = useRouter();
  const formId = useId();
  const [busy, setBusy] = useState<OrderStatus | 'confirm' | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const reasonField = useRef<HTMLInputElement>(null);
  const [shipping, setShipping] = useState(false);
  const [trackingCode, setTrackingCode] = useState('');
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const trackingField = useRef<HTMLInputElement>(null);

  const { moves, confirmPayment: paymentToConfirm } = actions;
  const canCancel = moves.some(({ to }) => to === ORDER_STATUSES.CANCELLED);
  const asksTrackingCode = moves.some(({ asks }) => asks === 'trackingCode');

  if (moves.length === 0) {
    return (
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <Check size={14} className="text-success-strong" aria-hidden="true" />
        این سفارش در وضعیت نهایی «{orderStatusBadge(status).label}» است و تغییر
        دیگری ندارد.
      </p>
    );
  }

  const move = async (body: AdminTransitionBody) => {
    const { to } = body;
    setBusy(to);
    try {
      await postData(apiAdminOrderTransitionsPath(orderId), body);
      // The server is now authoritative; re-render from it rather than tracking
      // the new status locally.
      router.refresh();
    } catch (requestError) {
      toast.error(
        reasonFrom(requestError) ??
          'تغییر وضعیت سفارش ناموفق بود. دوباره تلاش کن.',
      );
    } finally {
      setBusy(null);
    }
  };

  const confirmPayment = async () => {
    setBusy('confirm');
    try {
      await postData(apiAdminOrderConfirmPaymentPath(orderId), {});
      router.refresh();
    } catch (requestError) {
      toast.error(
        reasonFrom(requestError) ?? 'تأیید پرداخت ناموفق بود. دوباره تلاش کن.',
      );
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = adminTransitionBodySchema.safeParse({
      to: ORDER_STATUSES.CANCELLED,
      reason,
    });
    const refusal = !parsed.success
      ? (parsed.error.issues[0]?.message ??
        CANCELLATION_REASON_REQUIRED_MESSAGE)
      : !parsed.data.reason
        ? CANCELLATION_REASON_REQUIRED_MESSAGE
        : null;
    // Committed before focus moves: by the time focus lands back on the field,
    // it is already `aria-invalid` and described by the refusal.
    flushSync(() => setReasonError(refusal));
    if (refusal) reasonField.current?.focus();
    if (parsed.success && !refusal) await move(parsed.data);
  };

  const ship = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = adminTransitionBodySchema.safeParse({
      to: ORDER_STATUSES.SHIPPED,
      trackingCode,
    });
    const refusal = !parsed.success
      ? (parsed.error.issues[0]?.message ?? TRACKING_CODE_REQUIRED_MESSAGE)
      : !parsed.data.trackingCode
        ? TRACKING_CODE_REQUIRED_MESSAGE
        : null;
    flushSync(() => setTrackingError(refusal));
    if (refusal) trackingField.current?.focus();
    if (parsed.success && !refusal) await move(parsed.data);
  };

  return (
    <div>
      {paymentToConfirm && (
        <p className="text-muted-foreground mb-3 text-xs">
          رسید را بررسی کن. با «تأیید پرداخت» مشتری پیام «
          {orderStatusBadge(ORDER_STATUSES.PROCESSING).label}» را می‌بیند و بعد
          از آن می‌توانی سفارش را ارسال کنی.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {paymentToConfirm && (
          <button
            type="button"
            onClick={confirmPayment}
            disabled={busy !== null}
            data-umami-event="admin-panel-order-payment-confirm"
            className="bg-accent-strong hover:bg-accent-hover inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium text-white transition-colors disabled:opacity-50"
          >
            {busy === 'confirm' && (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            )}
            تأیید پرداخت
          </button>
        )}
        {moves.map(({ to, asks }) => {
          const isCancel = to === ORDER_STATUSES.CANCELLED;
          const opensForm = asks !== null;
          const formOpen = asks === 'reason' ? cancelling : shipping;
          return (
            <button
              key={to}
              type="button"
              // A move that asks for a field opens its form first — a
              // cancel's reason, a post shipment's tracking code; every
              // other move goes.
              onClick={() =>
                asks === 'reason'
                  ? setCancelling((open) => !open)
                  : asks === 'trackingCode'
                    ? setShipping((open) => !open)
                    : move({ to })
              }
              disabled={busy !== null}
              aria-expanded={opensForm ? formOpen : undefined}
              aria-controls={
                opensForm
                  ? `${formId}-${asks === 'reason' ? 'cancel' : 'ship'}`
                  : undefined
              }
              data-umami-event={`admin-panel-order-transition-${to}`}
              className={cn(
                'inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium transition-colors disabled:opacity-50',
                isCancel
                  ? 'border-destructive/40 text-destructive hover:bg-destructive-soft border-2'
                  : 'bg-accent-strong hover:bg-accent-hover text-white',
              )}
            >
              {busy === to && (
                <Loader2
                  size={14}
                  className="animate-spin"
                  aria-hidden="true"
                />
              )}
              {isCancel
                ? 'لغو سفارش'
                : `تغییر به «${orderStatusBadge(to, deliveryMethod).label}»`}
            </button>
          );
        })}
      </div>

      {asksTrackingCode && shipping && (
        <form
          id={`${formId}-ship`}
          onSubmit={ship}
          className="mt-4 flex flex-wrap items-end gap-3"
        >
          <div className="min-w-0 flex-1">
            <label
              htmlFor={`${formId}-tracking`}
              className="mb-1.5 block text-sm font-medium"
            >
              کد رهگیری پست
            </label>
            <input
              ref={trackingField}
              id={`${formId}-tracking`}
              name="trackingCode"
              type="text"
              dir="ltr"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              value={trackingCode}
              onChange={(event) => setTrackingCode(event.target.value)}
              // Room for the spaces a pasted slip groups the code with; the
              // schema folds them away before the length is checked.
              maxLength={TRACKING_CODE_MAX * 2}
              aria-invalid={trackingError ? true : undefined}
              aria-describedby={`${formId}-tracking-hint${trackingError ? ` ${formId}-tracking-error` : ''}`}
              data-umami-event="admin-panel-order-tracking-code"
              className="border-border focus-visible:border-accent-strong focus-visible:ring-ring w-full rounded-xl border-2 px-4 py-2.5 font-mono text-sm outline-none focus-visible:ring-2"
            />
          </div>
          <button
            type="submit"
            disabled={busy !== null}
            data-umami-event="admin-panel-order-ship-submit"
            className="bg-accent-strong hover:bg-accent-hover inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium text-white transition-colors disabled:opacity-50"
          >
            {busy === ORDER_STATUSES.SHIPPED && (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            )}
            ثبت ارسال
          </button>
          <p
            id={`${formId}-tracking-hint`}
            className="text-muted-foreground w-full text-xs"
          >
            کد رهگیری در صفحهٔ سفارش و پیامک مشتری نمایش داده می‌شود.
          </p>
          {trackingError && (
            <p
              id={`${formId}-tracking-error`}
              role="alert"
              className="text-destructive w-full text-xs"
            >
              {trackingError}
            </p>
          )}
        </form>
      )}

      {canCancel && cancelling && (
        <form
          id={`${formId}-cancel`}
          onSubmit={cancel}
          className="mt-4 flex flex-wrap items-end gap-3"
        >
          <div className="min-w-0 flex-1">
            <label
              htmlFor={`${formId}-reason`}
              className="mb-1.5 block text-sm font-medium"
            >
              دلیل لغو
            </label>
            <input
              ref={reasonField}
              id={`${formId}-reason`}
              name="reason"
              type="text"
              autoComplete="off"
              spellCheck
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={CANCELLATION_REASON_MAX}
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={reasonError ? `${formId}-error` : undefined}
              data-umami-event="admin-panel-order-cancel-reason"
              className="border-border focus-visible:border-accent-strong focus-visible:ring-ring w-full rounded-xl border-2 px-4 py-2.5 text-sm outline-none focus-visible:ring-2"
            />
          </div>
          <button
            type="submit"
            disabled={busy !== null}
            data-umami-event="admin-panel-order-cancel-submit"
            className="border-destructive/40 text-destructive hover:bg-destructive-soft inline-flex items-center gap-2 rounded-xl border-2 px-5 py-2.5 text-sm font-medium transition-colors disabled:opacity-50"
          >
            ثبت لغو
          </button>
          {reasonError && (
            <p
              id={`${formId}-error`}
              role="alert"
              className="text-destructive w-full text-xs"
            >
              {reasonError}
            </p>
          )}
        </form>
      )}

      {canCancel && (
        <p className="text-warning mt-4 flex items-start gap-1.5 text-xs">
          <AlertCircle
            size={12}
            className="mt-0.5 shrink-0"
            aria-hidden="true"
          />
          لغو سفارش موجودی اقلام را برمی‌گرداند؛ اگر پرداخت انجام شده باشد
          بازپرداخت دستی لازم است. دلیل برای مشتری نمایش داده می‌شود.
        </p>
      )}
    </div>
  );
}
