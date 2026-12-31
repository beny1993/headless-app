// The live sale campaign as the storefront shows it: the home banner and
// `/sale`. Reads `CampaignDao` and `ProductDao` per request — never through the
// storefront cache (`cached-reads.ts`), because whether it is live depends on
// the clock and its cards carry price and stock.
import { db } from '@/db';
import { CampaignDao } from '@/db/dao/CampaignDao';
import { ProductDao } from '@/db/dao/ProductDao';
import type { Campaign } from '@/db/schema/campaigns';
import type { Product, ProductCard } from '@/db/schema/catalog';
import { isCampaignLive } from '@/lib/campaign/campaign';
import { displayTitle } from '@/lib/catalog/variant';

export type LiveCampaign = {
  campaign: Campaign;
  /** In the admin's order, sold-out families last. */
  cards: ProductCard[];
};

/**
 * The campaign's cards in the admin's order. A picked size of a family shows
 * as its family's card (the shop lists heads only), once, at the first pick
 * that names it — but priced as the size picked: the shop's family card
 * prints the cheapest size with no «was», so a sale on any other size would
 * read full-price. Hidden products and families drop out (`cardsByIds`). A
 * family with nothing in stock goes last, keeping its order among those.
 */
export async function campaignCards(
  productIds: readonly string[],
): Promise<ProductCard[]> {
  const rows = await ProductDao.getByIds(db, [...productIds]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  // Family head → the first pick in it.
  const picks = new Map<string, Product>();
  for (const id of productIds) {
    const row = byId.get(id);
    if (!row || !row.isActive) continue;
    const head = row.variantOf ?? row.id;
    if (!picks.has(head)) picks.set(head, row);
  }
  const cards = new Map(
    (await ProductDao.cardsByIds([...picks.keys()])).map((card) => [
      card.id,
      card,
    ]),
  );
  const ordered = [...picks].flatMap(([head, picked]) => {
    const card = cards.get(head);
    return card ? [asPicked(card, picked)] : [];
  });
  return [
    ...ordered.filter((card) => card.familyInStock),
    ...ordered.filter((card) => !card.familyInStock),
  ];
}

/**
 * A family's card printed as the size on sale: its price and «was», its
 * stock, its name, and its page to open. A standalone product's card is
 * already that, so it is returned as the shop prints it.
 */
function asPicked(card: ProductCard, picked: Product): ProductCard {
  if (!card.familyHasMembers) return card;
  return {
    ...card,
    title: displayTitle(picked),
    price: picked.price,
    oldPrice: picked.oldPrice,
    stock: picked.stock,
    familyMinPrice: picked.price,
    familyPricesVary: false,
    familyInStock: picked.stock > 0,
    familyOpenSlug: picked.slug,
  };
}

/** The campaign when it is live at `now`, with its cards; otherwise `null`. */
export async function loadLiveCampaign(
  now: Date = new Date(),
): Promise<LiveCampaign | null> {
  const campaign = await CampaignDao.getCurrent();
  if (!campaign || !isCampaignLive(campaign, now)) return null;
  const items = await CampaignDao.items(campaign.id);
  return {
    campaign,
    cards: await campaignCards(items.map((item) => item.productId)),
  };
}
