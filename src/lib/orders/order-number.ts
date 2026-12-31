// The order number a shopper reads (`#۴۸۲۷۱۹`): a random six-digit number,
// never a count of the shop's orders. Client-safe, so the API schemas and the
// database default share one range. Orders placed before random numbers came in
// keep their small serial numbers, so a reader accepts any positive integer;
// only the generator is bound to this range.

/** The smallest number a new order can draw. */
export const ORDER_NO_MIN = 100_000;
/** The largest number a new order can draw. */
export const ORDER_NO_MAX = 999_999;

/**
 * How many draws `OrderDao.create` makes before it gives up. With 900,000
 * numbers, ten clashes in a row needs the range almost full; long before that
 * the range wants widening, and the error says so.
 */
export const ORDER_NO_ATTEMPTS = 10;
