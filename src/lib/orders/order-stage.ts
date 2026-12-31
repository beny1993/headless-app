// One order's stage: its status, how it is paid, how it travels, and whether
// a payment of it has settled — the four facts every reading of an order
// (its badge, the shopper's result copy, the receipt pill, the admin's
// «تأیید پرداخت» guard) is derived from. They take the stage, never a loose
// `isPaid` beside the order, so no page can forget it or pass a stale one.
//
// Client-safe like `order-status.ts`: a `'use client'` component receives a
// stage as a prop, so it stays a plain object and this file imports no
// drizzle / `pg`.
import type { DeliveryMethod } from '@/lib/orders/delivery-method';
import {
  ORDER_STATUSES,
  type OrderStatus,
  PAYMENT_METHODS,
  type PaymentMethod,
  PAYMENT_STATUSES,
  type PaymentStatus,
} from '@/lib/orders/order-status';

/**
 * The payment status that makes an order paid. The one definition: `orderStage`
 * reads it off the payment rows, and `OrderDao`'s `hasPaidPayment` subquery —
 * the paid flag of every list row and of `lockFacts` — tests the same
 * value with `exists`.
 */
export const PAID_PAYMENT_STATUS = PAYMENT_STATUSES.PAID;

export type OrderStage = {
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  deliveryMethod: DeliveryMethod;
  /**
   * Some payment of the order is `PAID_PAYMENT_STATUS`: a verified Zarinpal
   * payment, or a card-to-card transfer the admin confirmed (or that was
   * settled on delivery). What tells a confirmed `processing` order from one
   * whose receipt the admin has not checked yet.
   */
  isPaid: boolean;
};

/** What `orderStage` reads off an order loaded with its payments. */
export type OrderStageInput = {
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  deliveryMethod: DeliveryMethod;
  payments: readonly { status: PaymentStatus }[];
};

/**
 * The stage of one order read with its payments (the order pages). A list row
 * from `OrderDao` already is a stage: its `isPaid` is the same rule in SQL.
 */
export const orderStage = (order: OrderStageInput): OrderStage => ({
  status: order.status,
  paymentMethod: order.paymentMethod,
  deliveryMethod: order.deliveryMethod,
  isPaid: order.payments.some(
    (payment) => payment.status === PAID_PAYMENT_STATUS,
  ),
});

/**
 * A card-to-card order its receipt accepted: the stage «تأیید پرداخت» belongs
 * to. `confirmPayment` takes it here whether or not the transfer is confirmed
 * yet — a second tap is `already_confirmed`, not refused.
 */
export const takesPaymentConfirmation = (
  stage: Pick<OrderStage, 'status' | 'paymentMethod'>,
): boolean =>
  stage.status === ORDER_STATUSES.PROCESSING &&
  stage.paymentMethod === PAYMENT_METHODS.COD;

/**
 * A card-to-card order its receipt accepted, whose transfer the admin has not
 * confirmed yet: the admin's actions (`adminActions`) offer «تأیید پرداخت» in
 * place of shipping, and the server refuses to ship it
 * (`payment_unconfirmed`) by the same actions.
 */
export const awaitsPaymentConfirmation = (stage: OrderStage): boolean =>
  takesPaymentConfirmation(stage) && !stage.isPaid;
