// The payment's reference — «شناسه پرداخت» — as the admin and the shopper read
// it, one rule for both pages so the two can be read to each other over the
// phone and match.
//
//   · Zarinpal: the gateway's own ref id, minted on a successful verify and
//     printed on the payer's bank receipt. Null until then.
//   · Card to card: no gateway mints anything, so the shop does — derived from
//     the payment row's uuid, deterministically. Nothing to store or migrate:
//     every card-to-card payment ever taken has one the moment this ships, and
//     it never changes. A card-to-card order holds exactly one payment
//     (`payments_one_cod_per_order`), so the reference names the order's
//     payment unambiguously.
//
// Client-safe and pure: no drizzle, no `pg`.
import { PAYMENT_METHODS, type PaymentMethod } from '@/lib/orders/order-status';

/** Digits in a card-to-card reference. */
export const CARD_TO_CARD_REFERENCE_DIGITS = 10;

const MODULUS = 10n ** BigInt(CARD_TO_CARD_REFERENCE_DIGITS);

/**
 * A card-to-card payment's reference: ten ASCII digits read off the leading
 * 15 hex digits of its uuid. Of those 60 bits a uuid v4 fixes four (the
 * version nibble), leaving 56 random — far more than ten digits hold, so two
 * payments share a reference with odds of about one in ten billion per pair:
 * a display key a person reads out, not a lookup key.
 */
export const cardToCardReference = (paymentId: string): string => {
  const hex = paymentId.replace(/-/g, '').slice(0, 15);
  if (!/^[0-9a-f]{15}$/i.test(hex)) {
    throw new Error(`not a payment uuid: ${paymentId}`);
  }
  return (BigInt(`0x${hex}`) % MODULUS)
    .toString()
    .padStart(CARD_TO_CARD_REFERENCE_DIGITS, '0');
};

/** The reference a payment is known by, or `null` while it has none. */
export const paymentReference = (payment: {
  id: string;
  method: PaymentMethod;
  refId: string | null;
}): string | null =>
  payment.method === PAYMENT_METHODS.COD
    ? cardToCardReference(payment.id)
    : payment.refId;
