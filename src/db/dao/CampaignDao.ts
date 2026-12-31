// The sale campaign and its products. The app runs one campaign at a time: the
// newest row is "the" campaign, created by the admin's first save and edited in
// place after that (Yalda or Nowruz reuse it by editing). The price work that
// touches `products` is in `src/logic/admin/campaign.ts`, which calls this and
// `ProductDao` inside one transaction.
import { asc, desc, eq, inArray, and, sql } from 'drizzle-orm';
import { db, type Executor, type Tx } from '@/db';
import {
  campaignProducts,
  campaigns,
  type Campaign,
  type CampaignProduct,
} from '@/db/schema/campaigns';

export type CampaignFields = Pick<
  Campaign,
  | 'isEnabled'
  | 'title'
  | 'subtitle'
  | 'ctaLabel'
  | 'badgeLabel'
  | 'showCountdown'
  | 'startsAt'
  | 'endsAt'
>;

/**
 * The advisory-lock key every campaign write serializes on
 * ({@link CampaignDao.lockCurrent}). Above the int4 range, so it can never
 * equal the `hashtext(phone)` keys `OtpSendLogDao` locks on.
 */
const CAMPAIGN_LOCK_KEY = 7_202_611_210;

export class CampaignDao {
  /** The current campaign, or `null` before the admin's first save. */
  static async getCurrent(executor: Executor = db): Promise<Campaign | null> {
    const [row] = await executor
      .select()
      .from(campaigns)
      .orderBy(desc(campaigns.createdAt))
      .limit(1);
    return row ?? null;
  }

  /**
   * The current campaign locked `FOR UPDATE`, so two admin saves run one after
   * the other instead of both snapshotting the same product. `null` when there
   * is none yet.
   *
   * A transaction-scoped advisory lock comes first. Before the first save
   * there is no row for `FOR UPDATE` to hold, so two first saves would both
   * create a campaign, and the older one's sale prices would belong to a
   * campaign no page shows or ends. A row lock also hands a waiting caller
   * the row it queued on, never one created meanwhile; behind the advisory
   * lock, the next caller reads the table only after the first commits. Raw
   * SQL because Drizzle has no builder for it; the key is a fixed constant,
   * nothing from a request. A unique "one campaign" column is no fix: tests
   * insert campaign rows of their own.
   */
  static async lockCurrent(tx: Tx): Promise<Campaign | null> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${CAMPAIGN_LOCK_KEY}::bigint)`,
    );
    const [row] = await tx
      .select()
      .from(campaigns)
      .orderBy(desc(campaigns.createdAt))
      .limit(1)
      .for('update');
    return row ?? null;
  }

  static async create(tx: Tx, fields: CampaignFields): Promise<Campaign> {
    const [row] = await tx.insert(campaigns).values(fields).returning();
    return row;
  }

  static async update(
    tx: Tx,
    id: string,
    fields: Partial<CampaignFields>,
  ): Promise<Campaign> {
    const [row] = await tx
      .update(campaigns)
      .set(fields)
      .where(eq(campaigns.id, id))
      .returning();
    return row;
  }

  /** The campaign's products in `/sale` order. */
  static async items(
    campaignId: string,
    executor: Executor = db,
  ): Promise<CampaignProduct[]> {
    return executor
      .select()
      .from(campaignProducts)
      .where(eq(campaignProducts.campaignId, campaignId))
      .orderBy(asc(campaignProducts.position));
  }

  /**
   * Adds a product with the snapshot that will restore it. Only for a product
   * not on the campaign yet — re-snapshotting a priced product would record
   * its sale price as its regular one (the unique constraint refuses it).
   */
  static async addItem(
    tx: Tx,
    item: Pick<
      CampaignProduct,
      | 'campaignId'
      | 'productId'
      | 'position'
      | 'regularPrice'
      | 'regularOldPrice'
    >,
  ): Promise<void> {
    await tx.insert(campaignProducts).values(item);
  }

  /** Moves a product on the campaign; never touches its snapshot. */
  static async setPosition(
    tx: Tx,
    campaignId: string,
    productId: string,
    position: number,
  ): Promise<void> {
    await tx
      .update(campaignProducts)
      .set({ position })
      .where(
        and(
          eq(campaignProducts.campaignId, campaignId),
          eq(campaignProducts.productId, productId),
        ),
      );
  }

  static async removeItems(
    tx: Tx,
    campaignId: string,
    productIds: readonly string[],
  ): Promise<void> {
    if (productIds.length === 0) return;
    await tx
      .delete(campaignProducts)
      .where(
        and(
          eq(campaignProducts.campaignId, campaignId),
          inArray(campaignProducts.productId, [...productIds]),
        ),
      );
  }

  /** Which of `productIds` a campaign has priced. */
  static async pricedProductIds(
    productIds: readonly string[],
    executor: Executor = db,
  ): Promise<Set<string>> {
    if (productIds.length === 0) return new Set();
    const rows = await executor
      .select({ productId: campaignProducts.productId })
      .from(campaignProducts)
      .where(inArray(campaignProducts.productId, [...productIds]));
    return new Set(rows.map((row) => row.productId));
  }
}
