// The post tracking code an admin types when an order is handed to the post
// («تحویل پست داده شد»), and the one rule for reading it. Client-safe, beside
// `order-status.ts` and under the same constraint (no drizzle, `pg` or
// `@hono/zod-openapi`): the admin's ship control checks the field with this
// schema before sending, and the transition route validates the same schema —
// one contract, never a hand-mirrored copy.
//
// A tracking code is what the shopper copies into the post's tracking site, so
// it is stored as the post prints it: ASCII digits and Latin capitals, nothing
// else. What an admin pastes from a receipt or types on a Persian keyboard is
// folded into that form first — Persian or Arabic digits, the spaces and
// dashes a printed slip groups it with, lower case — so the same parcel never
// reads two ways.
import { z } from 'zod';
import { toAsciiDigits } from '@/lib/format';
import {
  DELIVERY_METHODS,
  type DeliveryMethod,
} from '@/lib/orders/delivery-method';

/**
 * Bounds of a code once folded. Iran Post's domestic codes are 20-odd digits
 * and an international one is 13 characters (`RR123456789IR`); the bounds sit
 * outside both so a real code is never refused, and still stop a stray word.
 */
export const TRACKING_CODE_MIN = 8;
export const TRACKING_CODE_MAX = 40;

/** Shown under the field, and the route's 400, when the code does not fit. */
export const TRACKING_CODE_INVALID_MESSAGE =
  'کد رهگیری فقط عدد و حرف لاتین است؛ آن را همان‌طور که روی رسید پست آمده وارد کنید.';

/** The route's 400 when a post order is shipped without one. */
export const TRACKING_CODE_REQUIRED_MESSAGE =
  'برای سفارش پستی، کد رهگیری پست را وارد کنید.';

/** Where the shopper looks the parcel up. */
export const POST_TRACKING_URL = 'https://tracking.post.ir/';

/** Characters a printed or pasted code is grouped with, dropped on read. */
const SEPARATORS = /[\s\-_\u200c\u200e\u200f]/g;

/** A pasted or typed code, in the one form it is stored and shown in. */
export const normalizeTrackingCode = (raw: string): string =>
  toAsciiDigits(raw).replace(SEPARATORS, '').toUpperCase();

/**
 * The tracking-code field of the ship request: normalized, then checked. An
 * absent or blank field reads as no code — whether one is required is the
 * delivery method's question (`requiresTrackingCode`), answered on the server.
 */
export const trackingCodeSchema = z
  .string()
  .transform(normalizeTrackingCode)
  .pipe(
    z.union([
      z.literal('').transform(() => undefined),
      z
        .string()
        .regex(/^[A-Z0-9]+$/, { error: TRACKING_CODE_INVALID_MESSAGE })
        .min(TRACKING_CODE_MIN, { error: TRACKING_CODE_INVALID_MESSAGE })
        .max(TRACKING_CODE_MAX, { error: TRACKING_CODE_INVALID_MESSAGE }),
    ]),
  )
  .optional();

/**
 * Whether shipping this order needs a tracking code: a post parcel does, a
 * courier ride from the shop does not — there is nothing to track.
 */
export const requiresTrackingCode = (deliveryMethod: DeliveryMethod): boolean =>
  deliveryMethod === DELIVERY_METHODS.POST;
