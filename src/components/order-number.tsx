import { toPersianDigits } from '@/lib/format';

/**
 * An order's number as «#۹۵۸۷۳», the `#` on the number's left — Benyamin's
 * choice (2026-10-31), the way «Order #95873» reads.
 *
 * Left alone in a right-to-left line, the browser would not do that after a
 * Persian word: Unicode's bidi rules read Persian digits that follow Arabic-
 * script letters as Arabic numbers, which a `#` does not join, so «سفارش #۹۵۸۷۳»
 * renders the `#` on the right, beside the word. An isolated left-to-right
 * run keeps `#` and digits together in that order wherever it sits.
 */
export function OrderNumber({ orderNo }: { orderNo: number }) {
  // One text node, so the `#` and its digits are one run.
  return <bdi dir="ltr">{`#${toPersianDigits(orderNo)}`}</bdi>;
}
