// A card-to-card order's transfer receipts: who may upload one, what the first
// one does, and who may read one back. Storage (the bytes) meets the order
// lifecycle's `recordReceipt` (the lock, the cap, the accept, the admins'
// alert) here, so it lives in src/logic/, never in the route.
//
// The flow Benyamin decided (2026-09-29): the shopper's FIRST receipt accepts
// the order — `awaiting_receipt → processing`, inside the insert's transaction,
// under the order's row lock — and the admins get the new-order SMS at that
// moment. The admin checks the receipt afterwards: confirms the transfer
// («تأیید پرداخت», when the shopper is told) and ships, or cancels with a
// reason. Later receipts (a second transfer) are kept and change nothing.
//
// Privacy: the bytes go to `receipts/<uuid>.<ext>`, a key no public URL serves;
// only `readReceipt` reads them, for the order's owner or an admin. A failure
// reports at most the order id — never the user, the bytes or a file name.
import * as Sentry from '@sentry/nextjs';
import { OrderDao } from '@/db/dao/OrderDao';
import { ReceiptDao } from '@/db/dao/ReceiptDao';
import { acceptsReceipts, MAX_RECEIPTS_PER_ORDER } from '@/lib/orders/receipt';
import { getStorageDriver, type StorageDriver } from '@/lib/storage';
import {
  contentTypeOfKey,
  objectKeyFor,
  RECEIPT_KEY_PREFIX,
  type AcceptedImageType,
} from '@/lib/storage/image-upload';
import {
  recordReceipt,
  type RecordReceiptResult,
} from '@/logic/orders/lifecycle';

/**
 * Whether `userId` may upload a receipt to order `orderId` right now — run by
 * the route BEFORE the body is read, so a refused upload is never buffered.
 * `not_found` is both a missing order and someone else's: one answer, so the
 * route cannot tell a stranger which orders exist. `uploadReceipt` checks the
 * owner, the method and the status again under the order's lock, and the cap
 * as it inserts: this is the fast path, not the gate.
 */
export const receiptUploadGate = async (
  orderId: string,
  userId: string,
): Promise<{
  outcome: 'ok' | 'not_found' | 'not_accepting' | 'cap_reached';
}> => {
  const order = await OrderDao.getById(orderId);
  if (!order || order.userId !== userId) return { outcome: 'not_found' };
  if (!acceptsReceipts(order)) return { outcome: 'not_accepting' };
  if ((await ReceiptDao.countByOrder(orderId)) >= MAX_RECEIPTS_PER_ORDER) {
    return { outcome: 'cap_reached' };
  }
  return { outcome: 'ok' };
};

/**
 * Takes a file nothing will ever reference back out. A failure is reported —
 * an orphaned receipt is someone's bank details sitting in storage — but never
 * thrown: the answer the shopper gets does not depend on it. Reported by the
 * order and the error's code alone: a filesystem error's message names the
 * file, and the file's name is the receipt's key.
 */
const deleteQuietly = (driver: StorageDriver, key: string, orderId: string) =>
  driver.delete(key).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code ?? (error as Error).name;
    console.warn(
      `[receipts] removing a refused receipt of order ${orderId} failed: ${code}`,
    );
    Sentry.captureMessage('[receipts] removing a refused receipt failed', {
      extra: { orderId, code },
    });
  });

/**
 * Store `bytes` (already sniffed as `type`) as a receipt of `userId`'s order
 * `orderId` — `userId` from the session, never the request.
 *
 * The object is written first, then recorded by the lifecycle's
 * `recordReceipt` — under the order's row lock, the cap, and the first
 * receipt's accept into `processing`, the admins told after the commit. Any
 * refusal, or a throw, takes the object back out.
 */
export const uploadReceipt = async (
  orderId: string,
  userId: string,
  bytes: Uint8Array,
  type: AcceptedImageType,
): Promise<RecordReceiptResult> => {
  const driver = getStorageDriver();
  const key = objectKeyFor(type, RECEIPT_KEY_PREFIX);

  await driver.put(key, bytes, type);

  let result: RecordReceiptResult;
  try {
    result = await recordReceipt(orderId, userId, {
      objectKey: key,
      contentType: type,
      size: bytes.byteLength,
    });
  } catch (error) {
    await deleteQuietly(driver, key, orderId);
    throw error;
  }
  if (result.outcome !== 'ok') await deleteQuietly(driver, key, orderId);
  return result;
};

/**
 * The bytes of receipt `receiptId` of order `orderId`, with the type its key
 * names (minted from the sniffed bytes; the row's `content_type` column is
 * never served) — for the order's owner (`{ userId }`, from the session) or
 * for an admin. `null` for a missing receipt, another customer's, one filed
 * under a different order, and one whose object is gone: the routes answer
 * all four with the same 404.
 */
export const readReceipt = async (
  orderId: string,
  receiptId: string,
  scope: { userId: string } | 'admin',
): Promise<{ contentType: string; bytes: Uint8Array } | null> => {
  const receipt =
    scope === 'admin'
      ? await ReceiptDao.getForOrderAsAdmin(receiptId, orderId)
      : await ReceiptDao.getOwnedForOrder(receiptId, orderId, scope.userId);
  const contentType = receipt && contentTypeOfKey(receipt.objectKey);
  if (!receipt || !contentType) return null;
  const bytes = await getStorageDriver().get(receipt.objectKey);
  return bytes && { contentType, bytes };
};
