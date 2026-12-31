// The Persian labels and badge tokens for order and payment statuses — the
// account orders tab and the customer order-detail page render these, and the
// admin orders story will reuse them.
//
// Client-safe: it imports only the status vocabulary (`order-status.ts`), no
// drizzle / `pg`, so a `'use client'` component can import it. Kept separate from
// `order-status.ts`, which stays pure domain + transition rules — this is display
// config, mapped exhaustively so a status added later fails the compile here
// (the `Record<…, …>` type forces every member) rather than rendering blank.
//
// Badge classes are the design's tokens, all defined in `src/app/globals.css`.
import {
  type OrderStatus,
  ORDER_STATUSES,
  type PaymentStatus,
  PAYMENT_STATUSES,
} from '@/lib/orders/order-status';
import {
  DELIVERY_METHODS,
  type DeliveryMethod,
} from '@/lib/orders/delivery-method';
import type { OrderStage } from '@/lib/orders/order-stage';

type StatusBadge = { label: string; badge: string };

const ORDER_STATUS_DISPLAY: Record<OrderStatus, StatusBadge> = {
  [ORDER_STATUSES.PENDING_PAYMENT]: {
    label: 'در انتظار پرداخت',
    badge: 'bg-warning-soft text-warning',
  },
  // Not «…پرداخت»: the Zarinpal badge and heading say that, and a locator —
  // or a shopper — must never mistake one wait for the other.
  [ORDER_STATUSES.AWAITING_RECEIPT]: {
    label: 'در انتظار رسید واریز',
    badge: 'bg-warning-soft text-warning',
  },
  [ORDER_STATUSES.PAID]: {
    label: 'پرداخت شده',
    badge: 'bg-info-soft text-info',
  },
  // Benyamin's wording (2026-10-31), read by shopper and admin alike: the
  // stage an order sits in, once the admin has accepted its payment, until it
  // ships. A card-to-card order whose receipt the admin has not confirmed yet
  // reads `AWAITING_REVIEW` instead (`orderStageBadge`).
  [ORDER_STATUSES.PROCESSING]: {
    label: 'پرداختی شما تأیید شد',
    badge: 'bg-tan-soft text-tan-strong',
  },
  [ORDER_STATUSES.SHIPPED]: {
    label: 'تحویل پست داده شد',
    badge: 'bg-accent-soft text-accent-hover',
  },
  [ORDER_STATUSES.DELIVERED]: {
    label: 'تحویل شده',
    badge: 'bg-success-soft text-success-strong',
  },
  [ORDER_STATUSES.CANCELLED]: {
    label: 'لغو شده',
    badge: 'bg-destructive-soft text-destructive',
  },
  [ORDER_STATUSES.FAILED]: {
    label: 'ناموفق',
    badge: 'bg-muted text-muted-foreground',
  },
};

const PAYMENT_STATUS_DISPLAY: Record<PaymentStatus, StatusBadge> = {
  [PAYMENT_STATUSES.PENDING]: {
    label: 'در انتظار پرداخت',
    badge: 'bg-warning-soft text-warning',
  },
  [PAYMENT_STATUSES.PAID]: {
    label: 'پرداخت شده',
    badge: 'bg-success-soft text-success-strong',
  },
  [PAYMENT_STATUSES.FAILED]: {
    label: 'ناموفق',
    badge: 'bg-destructive-soft text-destructive',
  },
};

/**
 * A `processing` order with no paid payment: a card-to-card receipt arrived
 * and accepted the order, but the admin has not confirmed the transfer yet
 * (Benyamin, 2026-10-31: «پرداختی شما تأیید شد» never shows before that).
 */
const AWAITING_REVIEW: StatusBadge = {
  label: 'رسید دریافت شد، در انتظار بررسی',
  badge: 'bg-warning-soft text-warning',
};

/**
 * A shipped courier order's label. «تحویل پست داده شد» would be untrue: a
 * courier ride from the shop never meets the post.
 */
const SHIPPED_BY_COURIER: StatusBadge = {
  ...ORDER_STATUS_DISPLAY[ORDER_STATUSES.SHIPPED],
  label: 'تحویل پیک داده شد',
};

/**
 * The plain Persian label + badge classes for an order status, where no one
 * order is shown: a status filter, a transition button, a sentence naming a
 * status. Pass a delivery method where there is one, so shipping to a courier
 * order reads as handed to the courier. One order's badge is `orderStageBadge`.
 */
export const orderStatusBadge = (
  status: OrderStatus,
  deliveryMethod?: DeliveryMethod,
): StatusBadge =>
  status === ORDER_STATUSES.SHIPPED &&
  deliveryMethod === DELIVERY_METHODS.COURIER
    ? SHIPPED_BY_COURIER
    : ORDER_STATUS_DISPLAY[status];

/**
 * One order's badge: its status in its delivery method's words, and a
 * `processing` order with no paid payment as waiting for the admin's review
 * of its receipt.
 */
export const orderStageBadge = (stage: OrderStage): StatusBadge =>
  stage.status === ORDER_STATUSES.PROCESSING && !stage.isPaid
    ? AWAITING_REVIEW
    : orderStatusBadge(stage.status, stage.deliveryMethod);

/** The Persian label + badge classes for a payment status. */
export const paymentStatusBadge = (status: PaymentStatus): StatusBadge =>
  PAYMENT_STATUS_DISPLAY[status];
