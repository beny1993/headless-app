// What an admin may do to one order now, per stage: the moves the panel
// offers, the field each asks for first, and «تأیید پرداخت». The one
// decision: `getAdminOrder` hands it to the page's control, which renders it
// and holds no rule of its own, and `adminMoveOrder` refuses by it under the
// order's lock (`adminMoveRefusal`), so the buttons and the guards cannot
// disagree.
//
// Client-safe like `order-stage.ts`: the actions cross into a `'use client'`
// component as a prop, so they are plain data and this file imports no
// drizzle / `pg`.
import {
  awaitsPaymentConfirmation,
  type OrderStage,
} from '@/lib/orders/order-stage';
import {
  adminNextStatuses,
  ORDER_STATUSES,
  type OrderStatus,
} from '@/lib/orders/order-status';
import { requiresTrackingCode } from '@/lib/orders/tracking';

/**
 * What a move asks for before it is sent: every cancel its reason (the
 * shopper reads it), a post shipment the post's tracking code.
 */
export type AdminMoveField = 'reason' | 'trackingCode';

export type AdminMove = { to: OrderStatus; asks: AdminMoveField | null };

export type AdminActions = {
  /**
   * The moves offered now, in the machine's order: `adminNextStatuses`, less
   * shipping while the transfer waits for «تأیید پرداخت». Empty for a
   * terminal order.
   */
  moves: readonly AdminMove[];
  /** Offer «تأیید پرداخت» (`awaitsPaymentConfirmation`). */
  confirmPayment: boolean;
};

const fieldAskedBy = (to: OrderStatus, stage: OrderStage) =>
  to === ORDER_STATUSES.CANCELLED
    ? 'reason'
    : to === ORDER_STATUSES.SHIPPED &&
        requiresTrackingCode(stage.deliveryMethod)
      ? 'trackingCode'
      : null;

/** The admin's allowed actions on an order at this stage. */
export const adminActions = (stage: OrderStage): AdminActions => {
  const confirmPayment = awaitsPaymentConfirmation(stage);
  return {
    moves: adminNextStatuses(stage.status)
      .filter((to) => !(confirmPayment && to === ORDER_STATUSES.SHIPPED))
      .map((to) => ({ to, asks: fieldAskedBy(to, stage) })),
    confirmPayment,
  };
};

/** Why the server refuses an admin's move (`adminMoveOrder`'s outcomes). */
export type AdminMoveRefusal =
  'illegal' | 'payment_unconfirmed' | 'reason_required' | 'tracking_required';

/**
 * Why `adminActions(stage)` does not allow moving to `to` with these fields,
 * or `null` when it does. A move it does not offer is `illegal` — save
 * shipping held back for «تأیید پرداخت», which is `payment_unconfirmed`,
 * before any field is asked for — then a move missing the field it asks for
 * is refused for that field.
 */
export const adminMoveRefusal = (
  stage: OrderStage,
  to: OrderStatus,
  fields: { reason?: string; trackingCode?: string },
): AdminMoveRefusal | null => {
  const actions = adminActions(stage);
  const move = actions.moves.find((offered) => offered.to === to);
  if (!move) {
    return actions.confirmPayment && to === ORDER_STATUSES.SHIPPED
      ? 'payment_unconfirmed'
      : 'illegal';
  }
  if (move.asks === 'reason' && !fields.reason) return 'reason_required';
  if (move.asks === 'trackingCode' && !fields.trackingCode) {
    return 'tracking_required';
  }
  return null;
};
