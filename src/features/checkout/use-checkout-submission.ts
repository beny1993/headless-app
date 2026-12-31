'use client';

// The checkout's order submission: create, then — for card to card — store
// the transfer's screenshot on the order created. The form hands it the body
// it built from its fields; everything from the Idempotency-Key to the page
// the shopper lands on is decided here.
//
// The rule it keeps (AGENTS.md, «Card to card waits for its receipt»): once
// the create has answered 2xx, nothing sends a second create or mints another
// Idempotency-Key. A screenshot that fails to store parks the checkout at
// `receipt-failed`, whose only way on is `resendReceipt` to that same order —
// and a resumed order (`?resume=`) starts there.
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { clearCart } from '@/features/storefront/cart/cart';
import {
  checkoutKeyFor,
  forgetCheckoutKey,
  type KeptKey,
} from './checkout-key';
import type { SummaryLine } from './order-summary';
import { ApiRequestError, postData, postForm } from '@/lib/api-client';
import { requestFieldErrors } from '@/lib/checkout/field-errors';
import {
  CHECKOUT_GENERIC_ERROR,
  REFUND_SENTENCE,
} from '@/lib/checkout/result-view';
import { startZarinpalPayment } from '@/lib/checkout/start-zarinpal-payment';
import type { CheckoutInput } from '@/lib/checkout/checkout-input';
import {
  API_PATHS,
  apiOrderReceiptsPath,
  checkoutResultPath,
} from '@/lib/constant/paths';
import type { AddressResponse } from '@/lib/hono/routes/me-addresses';
import type { CheckoutResultResponse } from '@/lib/hono/routes/checkout';
import { ORDER_STATUSES, PAYMENT_METHODS } from '@/lib/orders/order-status';
import type { DeliveryMethod } from '@/lib/orders/delivery-method';
import { RECEIPT_UPLOAD_FAILED, receiptSchema } from '@/lib/orders/receipt';
import { IMAGE_FIELD_NAME } from '@/lib/storage/image-upload';

/**
 * idle → submitting → (uploading, card to card) → redirecting. The button
 * disables off `idle`, and only a refused create ever returns to it. A
 * screenshot that fails to store parks the form at `receipt-failed`, from
 * where the button only resends it to the order already created — and a
 * resumed order (`?resume=`) starts there.
 */
export type SubmissionStatus =
  'idle' | 'submitting' | 'uploading' | 'receipt-failed' | 'redirecting';

/**
 * A card-to-card order of the shopper's still waiting for its receipt, as the
 * checkout resumes it (`findResumableReceiptOrder`, read by the page): its own
 * lines and server totals, for the summary.
 */
export type ResumableOrder = {
  orderId: string;
  deliveryMethod: DeliveryMethod;
  /** The note it was placed with, shown read-only on the retry. */
  customerNote: string | null;
  lines: SummaryLine[];
  subtotal: number;
  discount: number;
  shippingFee: number;
  total: number;
};

/**
 * A card-to-card order this form created whose screenshot did not store, or
 * the resumed one: the form stays to resend it to this order — never to
 * create another — and the summary shows the order, not the cart.
 * `addressToSave` is the address the shopper asked to keep, written once the
 * screenshot stores; a resumed order has none: its «save this address» went
 * with the old page.
 */
export type PlacedOrder = ResumableOrder & {
  addressToSave?: CheckoutInput['address'];
};

/** What the form sends: the create's body, and what the retry would need. */
export type CheckoutRequest = {
  body: CheckoutInput;
  /** The cart as the summary shows it, kept for a retry's summary. */
  lines: SummaryLine[];
  /** «این آدرس را در حساب کاربری‌ام ذخیره کن», as ticked. */
  saveAddress: boolean;
};

/**
 * The server's own sentence for a refused receipt — a 4xx: the order moved on,
 * or the file was refused — else a generic one. A 5xx message is a
 * developer's, never a shopper's.
 */
const receiptRefusal = (error: unknown): string =>
  error instanceof ApiRequestError && error.status < 500
    ? error.message
    : RECEIPT_UPLOAD_FAILED;

export function useCheckoutSubmission({
  resumed,
  onRefused,
}: {
  /** The order the form opens on the retry of, read once for initial state. */
  resumed: ResumableOrder | null;
  /**
   * A refused or unanswered create, with its `field: message` errors (empty
   * when it carried none). Called in the same update as the top alert, so the
   * form's focus-on-refusal sees both.
   */
  onRefused: (fields: Record<string, string>) => void;
}) {
  const router = useRouter();

  const [status, setStatus] = useState<SubmissionStatus>(
    resumed ? 'receipt-failed' : 'idle',
  );
  const [topError, setTopError] = useState<string | undefined>();
  // A create that got no answer — a 5xx, a dropped connection — may have
  // placed the order: the alert says to look before trying again.
  const [orderMayExist, setOrderMayExist] = useState(false);
  // The card-to-card transfer's screenshot: a file that passed the byte check,
  // or the refusal of the last one picked — or of its upload.
  const [receipt, setReceipt] = useState<File | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<PlacedOrder | null>(resumed);
  // The resend's own double-click guard; `inFlight` stays set once an order
  // exists, so the create can never run again.
  const resending = useRef(false);

  // The authoritative double-submit guard: set synchronously, so a second click
  // in the same tick returns before `postData` runs — the disabled button is
  // defense-in-depth, not the guarantee. Never sending a second create is the
  // point; the server-side `Idempotency-Key` is the last line if one slips out.
  // Set from the start for a resumed order, which exists already.
  const inFlight = useRef(resumed !== null);
  // The Idempotency-Keys, one per checkout body: a key is resent by every
  // retry of its body — after a reload too (`checkout-key.ts`) — and dropped
  // once its order is created. A refusal does not consume it, so the retry
  // carries the same key. This is their in-memory copy, for when storage
  // throws.
  const keptKeys = useRef<KeptKey[]>([]);

  /** The picker's answer: the file that passed, or why the pick did not. */
  const pickReceipt = (pick: { file: File | null; error: string | null }) => {
    setReceipt(pick.file);
    setReceiptError(pick.error);
  };

  /** Stores the screenshot on the order; on failure says why, under the picker. */
  const storeReceipt = async (orderId: string, file: File) => {
    setStatus('uploading');
    try {
      const form = new FormData();
      // Named «receipt», never the shopper's own file name.
      form.append(IMAGE_FIELD_NAME, file, 'receipt');
      await postForm(apiOrderReceiptsPath(orderId), form, receiptSchema);
      return true;
    } catch (error) {
      // 409: the order takes no receipt any more — cancelled while the retry
      // waited, or its receipts are full. A resend could only be refused
      // again; the order's page says where it stands, and why.
      if (error instanceof ApiRequestError && error.status === 409) {
        setStatus('redirecting');
        router.replace(checkoutResultPath(orderId));
        return false;
      }
      setReceiptError(receiptRefusal(error));
      setStatus('receipt-failed');
      return false;
    }
  };

  // Best-effort "save this address": the order already snapshotted the
  // address, so this only adds it to the address book. Swallowed on failure
  // (e.g. the per-user cap) — it must never block or fail the redirect after.
  const saveToAddressBook = async (address?: CheckoutInput['address']) => {
    if (!address) return;
    try {
      await postData<AddressResponse>(API_PATHS.ME_ADDRESSES, address);
    } catch {
      // intentionally ignored — checkout succeeded; saving is a convenience
    }
  };

  /** «ارسال دوباره رسید»: the screenshot again, to the order already created. */
  const resendReceipt = async () => {
    if (!placed || !receipt || resending.current) return;
    resending.current = true;
    const stored = await storeReceipt(placed.orderId, receipt);
    resending.current = false;
    if (!stored) return;
    setStatus('redirecting');
    await saveToAddressBook(placed.addressToSave);
    // Replaces the retry in history: Back never returns to it for an order
    // its screenshot has now accepted.
    router.replace(checkoutResultPath(placed.orderId));
  };

  /**
   * «ثبت سفارش». `prepare` is asked only past the double-submit guard: it
   * validates the fields and answers the request to send, or null to send
   * nothing.
   */
  const submit = async (prepare: () => CheckoutRequest | null) => {
    if (inFlight.current) return; // authoritative double-submit guard
    const request = prepare();
    if (!request) return;
    const { body } = request;
    const paymentMethod = body.paymentMethod;
    inFlight.current = true;
    setStatus('submitting');
    setTopError(undefined);
    setOrderMayExist(false);

    const idempotencyKey = await checkoutKeyFor(JSON.stringify(body), keptKeys);

    // The create is the only call whose failure re-enables the form: nothing
    // after its 2xx may, or a retry would place a second order.
    let order: CheckoutResultResponse;
    try {
      order = await postData<CheckoutResultResponse>(API_PATHS.CHECKOUT, body, {
        'Idempotency-Key': idempotencyKey,
      });
    } catch (error) {
      // No order this form knows of — release the guard, keep the key so a
      // retry of the same checkout stays idempotent, and re-enable the form.
      inFlight.current = false;
      setStatus('idle');

      // 422 (server refused a well-formed body) and 400 (body failed the zod
      // schema) both carry `field: message` errors — the form maps either to
      // its input. Anything with no matching field (e.g. a
      // missing-Idempotency-Key 400) is the request's own `message`, for the
      // top-level alert below.
      const { fields, message } = requestFieldErrors(
        error,
        CHECKOUT_GENERIC_ERROR,
      );
      // Field errors on an input show inline; everything else goes to the
      // top-level alert: `items.*` (a cart line), `paymentMethod` (where
      // createOrder's per-user caps and the online-payment refusal land — the
      // payment radios have no error slot, so the message would otherwise be
      // parsed, kept, and shown nowhere) and the request's own message.
      const top = Object.entries(fields)
        .filter(
          ([path]) =>
            path.startsWith('items.') ||
            path === 'paymentMethod' ||
            path === 'deliveryMethod',
        )
        .map(([, fieldMessage]) => fieldMessage);
      if (message) top.push(message);
      // A 4xx is the server's refusal: nothing was created. Anything else — a
      // 5xx, a dropped connection — leaves the outcome unknown and the order
      // may exist, so the alert says to look before trying again instead.
      const refused =
        error instanceof ApiRequestError &&
        error.status >= 400 &&
        error.status < 500;
      // The refund line goes only beside a refusal that blocks the order —
      // a cart line, the method or a cap, the request's own message — where
      // a card-to-card shopper may have transferred already. A refusal of
      // fields they can fix has none: it shows on those fields.
      if (refused && paymentMethod === PAYMENT_METHODS.COD && top.length > 0) {
        top.push(REFUND_SENTENCE);
      }
      setOrderMayExist(!refused);
      setTopError(refused && top.length > 0 ? top.join(' ') : undefined);
      onRefused(fields);
      return;
    }

    // 2xx: the order exists and its stock is reserved. From here every path
    // ends on this order's own page. The cart is cleared first, before the
    // upload or any gateway hop: an empty cart sends a fresh /checkout to the
    // shop, so it offers nothing to submit again.
    clearCart();
    forgetCheckoutKey(idempotencyKey, keptKeys); // consumed: this body is new again
    const addressToSave = request.saveAddress ? body.address : undefined;
    // The answer's status and the method sent decide what follows: the
    // upload only for card to card answered `awaiting_receipt`, the gateway
    // only for Zarinpal answered `pending_payment`, and anything else
    // straight to the order's page.
    const screenshot =
      order.status === ORDER_STATUSES.AWAITING_RECEIPT &&
      paymentMethod === PAYMENT_METHODS.COD
        ? receipt
        : null;
    const toGateway =
      order.status === ORDER_STATUSES.PENDING_PAYMENT &&
      paymentMethod === PAYMENT_METHODS.ZARINPAL;
    setStatus(screenshot ? 'uploading' : 'redirecting');

    // The screenshot accepts the card-to-card order. A refusal or a dropped
    // connection keeps the shopper here, the refusal under the picker, to
    // resend it to this same order (`resendReceipt`).
    if (screenshot && !(await storeReceipt(order.orderId, screenshot))) {
      setPlaced({
        orderId: order.orderId,
        deliveryMethod: order.deliveryMethod,
        customerNote: body.customerNote ?? null,
        addressToSave,
        lines: request.lines,
        subtotal: order.subtotal,
        discount: order.discount,
        shippingFee: order.shippingFee,
        total: order.total,
      });
      return;
    }
    setStatus('redirecting');
    await saveToAddressBook(addressToSave);

    if (toGateway) {
      try {
        await startZarinpalPayment(order.orderId);
      } catch {
        // The order is created (pending_payment); starting the gateway failed.
        // Land on the result page — it shows "pending" and a retry button.
        router.push(checkoutResultPath(order.orderId));
      }
    } else {
      router.push(checkoutResultPath(order.orderId));
    }
  };

  return {
    status,
    placed,
    topError,
    orderMayExist,
    receipt,
    receiptError,
    pickReceipt,
    submit,
    resendReceipt,
  };
}
