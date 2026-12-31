// Every stage's admin actions, written out by hand: the moves offered (and
// what each asks for first), «تأیید پرداخت», and how the server answers a
// move the actions do not allow. The page's buttons and `adminMoveOrder`'s
// guards both read these, so a change to either side changes a line here.
import { describe, expect, it } from 'vitest';
import {
  DELIVERY_METHODS,
  type DeliveryMethod,
} from '@/lib/orders/delivery-method';
import type { OrderStage } from '@/lib/orders/order-stage';
import {
  ORDER_STATUS_VALUES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  type OrderStatus,
} from '@/lib/orders/order-status';
import {
  adminActions,
  adminMoveRefusal,
  type AdminActions,
} from './admin-actions';

const {
  PENDING_PAYMENT,
  AWAITING_RECEIPT,
  PAID,
  PROCESSING,
  SHIPPED,
  DELIVERED,
  CANCELLED,
  FAILED,
} = ORDER_STATUSES;
const { POST, COURIER } = DELIVERY_METHODS;
const { ZARINPAL, COD } = PAYMENT_METHODS;

const stage = (over: Partial<OrderStage>): OrderStage => ({
  status: PROCESSING,
  paymentMethod: ZARINPAL,
  deliveryMethod: POST,
  isPaid: true,
  ...over,
});

/** A card-to-card order its receipt accepted, transfer not yet confirmed. */
const unconfirmed = (deliveryMethod: DeliveryMethod = POST) =>
  stage({ paymentMethod: COD, isPaid: false, deliveryMethod });

const CANCEL = { to: CANCELLED, asks: 'reason' } as const;
const NONE: AdminActions = { moves: [], confirmPayment: false };

describe('adminActions', () => {
  it.each<[string, OrderStage, AdminActions]>([
    [
      'a Zarinpal order waiting for its payment',
      stage({ status: PENDING_PAYMENT, isPaid: false }),
      { moves: [CANCEL], confirmPayment: false },
    ],
    [
      'a card-to-card order waiting for its receipt',
      stage({ status: AWAITING_RECEIPT, paymentMethod: COD, isPaid: false }),
      {
        moves: [{ to: PROCESSING, asks: null }, CANCEL],
        confirmPayment: false,
      },
    ],
    [
      'a paid Zarinpal order',
      stage({ status: PAID }),
      {
        moves: [{ to: PROCESSING, asks: null }, CANCEL],
        confirmPayment: false,
      },
    ],
    [
      'a processing Zarinpal post order',
      stage({}),
      {
        moves: [{ to: SHIPPED, asks: 'trackingCode' }, CANCEL],
        confirmPayment: false,
      },
    ],
    [
      'a processing Zarinpal courier order',
      stage({ deliveryMethod: COURIER }),
      { moves: [{ to: SHIPPED, asks: null }, CANCEL], confirmPayment: false },
    ],
    [
      'a card-to-card post order whose transfer is unconfirmed',
      unconfirmed(POST),
      { moves: [CANCEL], confirmPayment: true },
    ],
    [
      'a card-to-card courier order whose transfer is unconfirmed',
      unconfirmed(COURIER),
      { moves: [CANCEL], confirmPayment: true },
    ],
    [
      'a card-to-card post order whose transfer is confirmed',
      stage({ paymentMethod: COD }),
      {
        moves: [{ to: SHIPPED, asks: 'trackingCode' }, CANCEL],
        confirmPayment: false,
      },
    ],
    [
      'a card-to-card courier order whose transfer is confirmed',
      stage({ paymentMethod: COD, deliveryMethod: COURIER }),
      { moves: [{ to: SHIPPED, asks: null }, CANCEL], confirmPayment: false },
    ],
    [
      'a shipped post order',
      stage({ status: SHIPPED }),
      { moves: [{ to: DELIVERED, asks: null }], confirmPayment: false },
    ],
    [
      'a card-to-card order shipped before the confirm rule, still unpaid',
      stage({ status: SHIPPED, paymentMethod: COD, isPaid: false }),
      { moves: [{ to: DELIVERED, asks: null }], confirmPayment: false },
    ],
    ['a delivered order', stage({ status: DELIVERED }), NONE],
    ['a cancelled order', stage({ status: CANCELLED }), NONE],
    [
      'a cancelled card-to-card order never confirmed',
      stage({ status: CANCELLED, paymentMethod: COD, isPaid: false }),
      NONE,
    ],
    ['a failed order', stage({ status: FAILED, isPaid: false }), NONE],
  ])('%s', (_label, given, expected) => {
    expect(adminActions(given)).toEqual(expected);
  });

  it('never offers a gateway-owned status, at any stage', () => {
    for (const status of ORDER_STATUS_VALUES) {
      for (const paymentMethod of [ZARINPAL, COD]) {
        for (const deliveryMethod of [POST, COURIER]) {
          for (const isPaid of [false, true]) {
            const targets = adminActions({
              status,
              paymentMethod,
              deliveryMethod,
              isPaid,
            }).moves.map(({ to }) => to);
            expect(targets).not.toContain(PAID);
            expect(targets).not.toContain(FAILED);
          }
        }
      }
    }
  });
});

describe('adminMoveRefusal', () => {
  it.each<
    [
      string,
      OrderStage,
      OrderStatus,
      { reason?: string; trackingCode?: string },
      ReturnType<typeof adminMoveRefusal>,
    ]
  >([
    [
      'accepting a waiting receipt by hand',
      stage({ status: AWAITING_RECEIPT, paymentMethod: COD, isPaid: false }),
      PROCESSING,
      {},
      null,
    ],
    ['moving a paid order on', stage({ status: PAID }), PROCESSING, {}, null],
    [
      'delivering a shipped order',
      stage({ status: SHIPPED }),
      DELIVERED,
      {},
      null,
    ],
    [
      'a cancel with its reason',
      stage({}),
      CANCELLED,
      { reason: 'ناموجود' },
      null,
    ],
    ['a cancel with no reason', stage({}), CANCELLED, {}, 'reason_required'],
    [
      'a cancel with no reason, transfer unconfirmed',
      unconfirmed(),
      CANCELLED,
      {},
      'reason_required',
    ],
    [
      'a post ship with its code',
      stage({}),
      SHIPPED,
      { trackingCode: 'RR123456789IR' },
      null,
    ],
    ['a post ship with no code', stage({}), SHIPPED, {}, 'tracking_required'],
    [
      'a courier ship with no code',
      stage({ deliveryMethod: COURIER }),
      SHIPPED,
      {},
      null,
    ],
    // Checked before the tracking code: told why it cannot ship, not asked
    // for a field that would not get it shipped.
    [
      'shipping an unconfirmed post order with no code',
      unconfirmed(POST),
      SHIPPED,
      {},
      'payment_unconfirmed',
    ],
    [
      'shipping an unconfirmed post order with its code',
      unconfirmed(POST),
      SHIPPED,
      { trackingCode: 'RR123456789IR' },
      'payment_unconfirmed',
    ],
    [
      'shipping an unconfirmed courier order',
      unconfirmed(COURIER),
      SHIPPED,
      {},
      'payment_unconfirmed',
    ],
    [
      'booking a payment by hand',
      stage({ status: PENDING_PAYMENT, isPaid: false }),
      PAID,
      {},
      'illegal',
    ],
    [
      'failing an order by hand',
      stage({ status: PENDING_PAYMENT, isPaid: false }),
      FAILED,
      {},
      'illegal',
    ],
    ['skipping to delivered', stage({}), DELIVERED, {}, 'illegal'],
    ['a self-move', unconfirmed(), PROCESSING, {}, 'illegal'],
    [
      'shipping a waiting order',
      stage({ status: AWAITING_RECEIPT, paymentMethod: COD, isPaid: false }),
      SHIPPED,
      {},
      'illegal',
    ],
    [
      'cancelling a shipped order',
      stage({ status: SHIPPED }),
      CANCELLED,
      { reason: 'دیر شد' },
      'illegal',
    ],
    [
      'moving a delivered order',
      stage({ status: DELIVERED }),
      CANCELLED,
      { reason: 'دیر شد' },
      'illegal',
    ],
  ])('%s', (_label, given, to, fields, expected) => {
    expect(adminMoveRefusal(given, to, fields)).toBe(expected);
  });
});
