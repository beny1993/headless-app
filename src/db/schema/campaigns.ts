// Storefront sale campaigns (Black Friday first, then an always-on discount): an
// optional time window, the banner's copy and badge, whether the end is
// counted down, and the products on sale, each with the price it had before
// the campaign touched it.
//
// The sale price itself is NOT stored here. It is written onto the product
// (`products.price` = the sale price, `products.old_price` = the price it had
// before), because the cart, checkout's re-price and the `order_items`
// snapshot all read `products.price` — so what a shopper sees is what they
// pay, and no money path learns about campaigns. What lives here is the
// snapshot that puts the product back: `regular_price`/`regular_old_price` are
// taken once, when the product joins the campaign, and are never rewritten
// while it stays (`src/logic/admin/campaign.ts`).
//
// House rules, as everywhere: money is integer Toman in `bigint`, every
// timestamp is `timestamptz`, and the CHECKs are the last trust boundary.
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, updatedAt } from '@/db/schema/columns';
import { products } from '@/db/schema/catalog';

export const campaigns = pgTable(
  'campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The admin's switch; the window alone never shows a campaign. */
    isEnabled: boolean('is_enabled').default(false).notNull(),
    title: text('title').notNull(),
    subtitle: text('subtitle').notNull(),
    ctaLabel: text('cta_label').notNull(),
    /**
     * The small tag before the copy on the strip and the banner («بلک فرایدی»).
     * Blank shows none, for a sale that is not an occasion (Benyamin,
     * 2026-11-28: the campaign also runs as an always-on discount).
     */
    badgeLabel: text('badge_label').default('').notNull(),
    /**
     * Whether the storefront prints the end: the «تا ۱۰ دی» label and the live
     * countdowns. Off, a dated campaign still ends at `endsAt`, unannounced.
     */
    showCountdown: boolean('show_countdown').default(true).notNull(),
    /** Inclusive start; `null` is live from the moment it is switched on. */
    startsAt: timestamp('starts_at', { withTimezone: true }),
    /** Exclusive end, over AT this instant; `null` runs until it is ended. */
    endsAt: timestamp('ends_at', { withTimezone: true }),
    createdAt,
    updatedAt,
  },
  (table) => [
    // Either end open passes: a CHECK on a null comparison is not false.
    check('campaigns_window_valid', sql`${table.endsAt} > ${table.startsAt}`),
  ],
);

export const campaignProducts = pgTable(
  'campaign_products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    /**
     * `cascade`, not `restrict`: a campaign row must never be what keeps the
     * admin's 🗑 from deleting a product (`product-removal.ts` decides on
     * `order_items` and members only). A deleted product has no price left
     * to restore.
     */
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    /** The admin's order on `/sale`, 0-based. */
    position: integer('position').notNull(),
    /** `products.price` when the product joined the campaign. */
    regularPrice: bigint('regular_price', { mode: 'number' }).notNull(),
    /** `products.old_price` when the product joined the campaign. */
    regularOldPrice: bigint('regular_old_price', { mode: 'number' }),
    createdAt,
  },
  (table) => [
    // A product is on one campaign at most: two snapshots of one product
    // could not both be restored, and the second would have recorded the
    // first's sale price as the regular one. It is also what refuses two
    // concurrent FIRST saves, which have no campaign row yet to queue on.
    unique('campaign_products_product_unique').on(table.productId),
    check(
      'campaign_products_regular_price_positive',
      sql`${table.regularPrice} > 0`,
    ),
    check(
      'campaign_products_position_non_negative',
      sql`${table.position} >= 0`,
    ),
  ],
);

export type Campaign = typeof campaigns.$inferSelect;
export type CampaignProduct = typeof campaignProducts.$inferSelect;
