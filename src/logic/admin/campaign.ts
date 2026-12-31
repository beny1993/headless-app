// The admin's «کمپین» writes: save the campaign (window, copy, products and
// their sale prices) and end it. Both move `products.price`/`old_price` and the
// campaign rows together, in ONE transaction, hence src/logic/.
//
// The price contract (Benyamin, 2026-11-21: prices go live when saved):
//   · A product joining the campaign is snapshotted ONCE — its price and «was»
//     price at that moment — then gets `price = sale`, `old_price = its regular
//     price`. The card reads «was X, now Y» and checkout charges Y, because
//     checkout only ever reads `products.price`.
//   · A product already on the campaign is re-priced from its snapshot and is
//     never snapshotted again: a second snapshot would record the SALE price
//     as the regular one, and ending the campaign would then "restore" the sale.
//   · A sale price must be below the snapshot's `price`, not its `old_price`:
//     a product at 80 «was 100» put on sale at 90 would be a price rise
//     wearing a sale badge.
//   · Leaving the campaign — dropped from the list, or «پایان کمپین» — puts
//     the snapshot back exactly, and the product form may edit its price again
//     (`ProductDao.assertPriceEditable` refuses it while on the campaign).
//
// Locks: the campaign row first (two admin saves queue instead of racing to
// snapshot), then every product touched in id order (`lockForPricing`).
import { db, type Tx } from '@/db';
import { CampaignDao } from '@/db/dao/CampaignDao';
import { ProductDao, type PricingRow } from '@/db/dao/ProductDao';
import type { Campaign, CampaignProduct } from '@/db/schema/campaigns';
import type { Product } from '@/db/schema/catalog';
import type { CampaignInput } from '@/lib/campaign/campaign';
import { displayTitle } from '@/lib/catalog/variant';
import { formatToman } from '@/lib/format';

/** Per-field refusals that needed the products to decide, as `path: message`. */
export class CampaignInputError extends Error {
  constructor(readonly errors: string[]) {
    super('کمپین ذخیره نشد؛ ورودی را بررسی کن.');
    this.name = 'CampaignInputError';
  }
}

export const CAMPAIGN_PRODUCT_UNAVAILABLE =
  'این محصول یافت نشد یا غیرفعال است.';
export const salePriceTooHighMessage = (regular: number) =>
  `قیمت حراج باید کمتر از قیمت عادی (${formatToman(regular)}) باشد.`;

const restore = (tx: Tx, item: CampaignProduct) =>
  ProductDao.setPrice(
    tx,
    item.productId,
    item.regularPrice,
    item.regularOldPrice,
  );

/**
 * Saves the whole campaign as the admin's form has it. Throws
 * {@link CampaignInputError} (nothing written) when a product is gone or a
 * sale price is not below its regular price.
 */
export async function saveCampaign(input: CampaignInput): Promise<Campaign> {
  const { items: wanted, ...fields } = input;
  return db.transaction(async (tx) => {
    const current = await CampaignDao.lockCurrent(tx);
    const campaign = current
      ? await CampaignDao.update(tx, current.id, fields)
      : await CampaignDao.create(tx, fields);

    const existing = current ? await CampaignDao.items(campaign.id, tx) : [];
    const onCampaign = new Map(existing.map((item) => [item.productId, item]));
    const rows = new Map(
      (
        await ProductDao.lockForPricing(tx, [
          ...new Set([
            ...existing.map((item) => item.productId),
            ...wanted.map((item) => item.productId),
          ]),
        ])
      ).map((row) => [row.id, row]),
    );

    const errors: string[] = [];
    wanted.forEach((item, index) => {
      const row = rows.get(item.productId);
      const snapshot = onCampaign.get(item.productId);
      // A product already on the campaign may have been hidden since; it
      // stays (the storefront drops it) so its snapshot is not orphaned. A
      // new pick has to be something the shop sells.
      if (!row || (!snapshot && !row.isActive)) {
        errors.push(
          `items.${index}.productId: ${CAMPAIGN_PRODUCT_UNAVAILABLE}`,
        );
        return;
      }
      const regular = snapshot ? snapshot.regularPrice : row.price;
      if (item.salePrice >= regular) {
        errors.push(
          `items.${index}.salePrice: ${salePriceTooHighMessage(regular)}`,
        );
      }
    });
    if (errors.length > 0) throw new CampaignInputError(errors);

    const keep = new Set(wanted.map((item) => item.productId));
    const leaving = existing.filter((item) => !keep.has(item.productId));
    for (const item of leaving) await restore(tx, item);
    await CampaignDao.removeItems(
      tx,
      campaign.id,
      leaving.map((item) => item.productId),
    );

    for (const [position, item] of wanted.entries()) {
      const snapshot = onCampaign.get(item.productId);
      if (snapshot) {
        await CampaignDao.setPosition(
          tx,
          campaign.id,
          item.productId,
          position,
        );
        await ProductDao.setPrice(
          tx,
          item.productId,
          item.salePrice,
          snapshot.regularPrice,
        );
        continue;
      }
      const row = rows.get(item.productId) as PricingRow;
      await CampaignDao.addItem(tx, {
        campaignId: campaign.id,
        productId: item.productId,
        position,
        regularPrice: row.price,
        regularOldPrice: row.oldPrice,
      });
      await ProductDao.setPrice(tx, item.productId, item.salePrice, row.price);
    }
    return campaign;
  });
}

/**
 * «پایان کمپین و برگرداندن قیمت‌ها»: every product goes back to its snapshot,
 * the list empties and the switch turns off. The copy and the dates stay for
 * next time. `null` when there is no campaign.
 */
export async function endCampaign(): Promise<Campaign | null> {
  return db.transaction(async (tx) => {
    const current = await CampaignDao.lockCurrent(tx);
    if (!current) return null;
    const items = await CampaignDao.items(current.id, tx);
    await ProductDao.lockForPricing(
      tx,
      items.map((item) => item.productId),
    );
    for (const item of items) await restore(tx, item);
    await CampaignDao.removeItems(
      tx,
      current.id,
      items.map((item) => item.productId),
    );
    return CampaignDao.update(tx, current.id, { isEnabled: false });
  });
}

/** One product row on the admin page. */
export type AdminCampaignItem = {
  productId: string;
  title: string;
  slug: string;
  salePrice: number;
  regularPrice: number;
  isActive: boolean;
  stock: number;
};

const toAdminItem = (
  item: CampaignProduct,
  product: Product,
): AdminCampaignItem => ({
  productId: item.productId,
  title: displayTitle(product),
  slug: product.slug,
  salePrice: product.price,
  regularPrice: item.regularPrice,
  isActive: product.isActive,
  stock: product.stock,
});

/** The campaign and its products as the admin page shows them. */
export async function getAdminCampaign(): Promise<{
  campaign: Campaign | null;
  items: AdminCampaignItem[];
}> {
  const campaign = await CampaignDao.getCurrent();
  if (!campaign) return { campaign: null, items: [] };
  const items = await CampaignDao.items(campaign.id);
  const products = new Map(
    (
      await ProductDao.getByIds(
        db,
        items.map((item) => item.productId),
      )
    ).map((product) => [product.id, product]),
  );
  return {
    campaign,
    items: items.flatMap((item) => {
      const product = products.get(item.productId);
      return product ? [toAdminItem(item, product)] : [];
    }),
  };
}
