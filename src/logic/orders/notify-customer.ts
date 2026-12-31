// The shopper's own order SMS — two of them, one per stage they wait on:
//
//   · `confirmed` — «پرداختی شما تأیید شد»: the admin accepted the order, and
//     never earlier (Benyamin, 2026-10-31). Sent on «تأیید پرداخت» for a
//     card-to-card order (`confirmPayment`), on a waiting one accepted
//     by hand, and on a paid Zarinpal order moved to `processing`.
//   · `shipped` — «تحویل پست داده شد», with the post's tracking code: a post
//     order handed to the post. A courier order gets none: no parcel, no code,
//     and «پست» would be untrue.
//
// It goes to the account that placed the order, never the recipient typed at
// checkout: that is the person who reads the order page, and a number typed
// into a form is not one this shop has verified.
//
// The same two promises as `notify-new-order.ts`, for the same reason — every
// hook site `void`s the call after its transaction has committed:
//
//   · It NEVER rejects. Node 24 exits on an unhandled rejection.
//   · It never delays or undoes the move it reports. A provider that hangs or
//     refuses leaves the order exactly where the admin or the shopper put it.
//
// A template not yet created on the SMS.ir panel is a skip with one warning,
// not a failure per order (`isSmsTemplateConfigured`).
import * as Sentry from '@sentry/nextjs';
import { OrderDao } from '@/db/dao/OrderDao';
import { UserDao } from '@/db/dao/UserDao';
import { toPersianDigits } from '@/lib/format';
import {
  isSmsTemplateConfigured,
  orderConfirmedSms,
  orderShippedSms,
  sendSms,
  SMS_TEMPLATES,
  type OrderConfirmedSmsMessage,
  type OrderShippedSmsMessage,
} from '@/lib/sms';
import { warnOnce } from '@/lib/warn-once';

/** The two stages a shopper is told about. */
export type CustomerOrderEvent = 'confirmed' | 'shipped';

const TEMPLATE_OF = {
  confirmed: SMS_TEMPLATES.ORDER_CONFIRMED,
  shipped: SMS_TEMPLATES.ORDER_SHIPPED,
} as const;

/**
 * The SMS for one event, as the seam carries it — or `null` when there is
 * nothing to send: a shipment with no tracking code is a courier ride (or an
 * order shipped before codes were asked for), and its SMS would say «پست» and
 * hand over an empty code. Pure.
 *
 * The order number goes through `toPersianDigits`, never `formatNumber`: a
 * thousands separator in an order number reads as a price. The tracking code
 * does NOT: the shopper copies it into the post's site, which reads ASCII.
 */
export const customerOrderSms = (
  event: CustomerOrderEvent,
  order: { orderNo: number; trackingCode: string | null },
): OrderConfirmedSmsMessage | OrderShippedSmsMessage | null => {
  const ORDER = toPersianDigits(order.orderNo);
  if (event === 'confirmed') return orderConfirmedSms({ ORDER });
  if (!order.trackingCode) return null;
  return orderShippedSms({ ORDER, TRACKING: order.trackingCode });
};

/**
 * One report per failed SMS: the order number and the event, and nothing else
 * — never the shopper's phone (the privacy contract in src/lib/sentry.ts). Its
 * own try/catch, because it runs inside the catch below.
 */
const report = (
  error: unknown,
  event: CustomerOrderEvent,
  orderNo?: number,
) => {
  try {
    console.error(
      `[customer-sms] ${event} SMS failed for order ${orderNo ?? 'unknown'}`,
      error,
    );
    Sentry.captureException(error, { extra: { orderNo, event } });
  } catch {
    // Nowhere left to report to.
  }
};

/**
 * Tell the shopper who placed order `orderId` that it reached `event`.
 * Catches everything; never rejects.
 */
export async function notifyCustomer(
  orderId: string,
  event: CustomerOrderEvent,
): Promise<void> {
  let orderNo: number | undefined;
  try {
    const template = TEMPLATE_OF[event];
    if (!isSmsTemplateConfigured(template)) {
      warnOnce(
        `customer-sms-${template}`,
        `[customer-sms] the ${template} SMS.ir template id is not set; ` +
          'shoppers are not being sent this SMS (see .env.example).',
      );
      return;
    }

    const order = await OrderDao.getById(orderId);
    if (!order)
      throw new Error(`no order ${orderId} to tell its shopper about`);
    orderNo = order.orderNo;

    const message = customerOrderSms(event, order);
    if (!message) return;

    // An email-era account has no phone: nobody to text, nothing failed.
    const phone = await UserDao.getPhoneNumber(order.userId);
    if (!phone) return;

    await sendSms(phone, message);
  } catch (error) {
    report(error, event, orderNo);
  }
}
