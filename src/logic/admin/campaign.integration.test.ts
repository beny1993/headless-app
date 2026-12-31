// Needs a live database — see src/db/test-db.ts. The campaign writes prices
// onto products and must give back exactly what it took; the snapshot, the
// unique pair, the cascade on a product delete and the price lock are all
// properties of real rows and transactions a mocked `db` cannot show.
//
// Each test runs on its own campaign row, inserted as the newest so it is "the"
// campaign, and ended and deleted afterwards — a campaign already in the dev
// database stays as it was. The products are `test-…` fixtures.
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { campaignProducts, campaigns } from '@/db/schema/campaigns';
import { products, type Product } from '@/db/schema/catalog';
import { databaseReachable, importWithDb, testDb } from '@/db/test-db';
import { OrderFixtures } from '@/db/order-test-fixtures';
import {
  campaignInputSchema,
  type CampaignFormInput,
} from '@/lib/campaign/campaign';

const {
  saveCampaign,
  endCampaign,
  getAdminCampaign,
  CampaignInputError,
  CAMPAIGN_PRODUCT_UNAVAILABLE,
  salePriceTooHighMessage,
} = await importWithDb(() => import('./campaign'));
const { ProductDao, ProductOnSaleError, PriceConflictError } =
  await importWithDb(() => import('@/db/dao/ProductDao'));
const { campaignCards, loadLiveCampaign } = await importWithDb(
  () => import('@/logic/storefront/campaign'),
);

const HOUR = 60 * 60 * 1000;

describe.skipIf(!databaseReachable)('sale campaign prices', () => {
  const fx = new OrderFixtures();
  let campaignId: string;

  beforeEach(async () => {
    // Newer than any campaign already there, so this test's row is current.
    const [row] = await testDb
      .insert(campaigns)
      .values({
        isEnabled: false,
        title: 'کمپین آزمایشی',
        subtitle: 'زیرعنوان',
        ctaLabel: 'دکمه',
        startsAt: new Date(Date.now() - HOUR),
        endsAt: new Date(Date.now() + HOUR),
        createdAt: new Date(Date.now() + 60_000),
      })
      .returning();
    campaignId = row.id;
  });

  afterEach(async () => {
    await testDb.delete(campaigns).where(eq(campaigns.id, campaignId));
    await fx.cleanup();
  });

  const save = (
    items: { product: Product; salePrice: number }[],
    over: Partial<CampaignFormInput> = {},
  ) =>
    saveCampaign(
      campaignInputSchema.parse({
        isEnabled: true,
        title: 'بلک فرایدی',
        subtitle: 'تخفیف ویژه',
        ctaLabel: 'دیدن',
        badgeLabel: 'بلک فرایدی',
        showCountdown: true,
        startsAt: '2026-01-01T00:00',
        endsAt: '2099-01-01T00:00',
        items: items.map(({ product, salePrice }) => ({
          productId: product.id,
          salePrice,
        })),
        ...over,
      }),
    );

  const pricesOf = async (product: Product) => {
    const [row] = await testDb
      .select({ price: products.price, oldPrice: products.oldPrice })
      .from(products)
      .where(eq(products.id, product.id));
    return row;
  };

  const itemsOf = () =>
    testDb
      .select()
      .from(campaignProducts)
      .where(eq(campaignProducts.campaignId, campaignId))
      .orderBy(campaignProducts.position);

  it('edits the current campaign rather than adding one', async () => {
    const saved = await save([]);
    expect(saved.id).toBe(campaignId);
    expect(saved.title).toBe('بلک فرایدی');
  });

  it('stores an always-on sale: no dates, no badge, no countdown', async () => {
    const category = await fx.category();
    const plain = await fx.product(category, { price: 100_000 });
    const saved = await save([{ product: plain, salePrice: 70_000 }], {
      startsAt: '',
      endsAt: '',
      badgeLabel: '',
      showCountdown: false,
    });
    expect(saved).toMatchObject({
      startsAt: null,
      endsAt: null,
      badgeLabel: '',
      showCountdown: false,
    });
    // Live whatever the clock says, with its card, until it is ended.
    for (const now of ['2000-01-01T00:00:00Z', '2099-01-01T00:00:00Z']) {
      const live = await loadLiveCampaign(new Date(now));
      expect(live?.campaign.id).toBe(campaignId);
      expect(live?.cards.map((card) => card.id)).toEqual([plain.id]);
    }
    await endCampaign();
    expect(await pricesOf(plain)).toEqual({ price: 100_000, oldPrice: null });
  });

  it('puts the sale price on the product, its regular price as the «was»', async () => {
    const category = await fx.category();
    const plain = await fx.product(category, { price: 100_000 });
    await save([{ product: plain, salePrice: 70_000 }]);

    expect(await pricesOf(plain)).toEqual({ price: 70_000, oldPrice: 100_000 });
    expect(await itemsOf()).toMatchObject([
      { productId: plain.id, regularPrice: 100_000, regularOldPrice: null },
    ]);
  });

  it('shows an already-discounted product «was» its price before the campaign', async () => {
    const category = await fx.category();
    const discounted = await fx.product(category, {
      price: 80_000,
      oldPrice: 100_000,
    });
    await save([{ product: discounted, salePrice: 60_000 }]);

    expect(await pricesOf(discounted)).toEqual({
      price: 60_000,
      oldPrice: 80_000,
    });
    await endCampaign();
    // Both halves of the pair come back.
    expect(await pricesOf(discounted)).toEqual({
      price: 80_000,
      oldPrice: 100_000,
    });
  });

  it('never re-snapshots: saving twice and ending restores the originals', async () => {
    const category = await fx.category();
    const a = await fx.product(category, { price: 100_000 });
    const b = await fx.product(category, { price: 50_000, oldPrice: 60_000 });

    await save([
      { product: a, salePrice: 90_000 },
      { product: b, salePrice: 40_000 },
    ]);
    // Re-priced and reordered: the snapshot must still be the regular price.
    await save([
      { product: b, salePrice: 30_000 },
      { product: a, salePrice: 75_000 },
    ]);
    expect(await pricesOf(a)).toEqual({ price: 75_000, oldPrice: 100_000 });
    expect(await pricesOf(b)).toEqual({ price: 30_000, oldPrice: 50_000 });
    expect((await itemsOf()).map((item) => item.productId)).toEqual([
      b.id,
      a.id,
    ]);

    const ended = await endCampaign();
    expect(ended?.isEnabled).toBe(false);
    expect(await pricesOf(a)).toEqual({ price: 100_000, oldPrice: null });
    expect(await pricesOf(b)).toEqual({ price: 50_000, oldPrice: 60_000 });
    expect(await itemsOf()).toEqual([]);
  });

  it('restores a product dropped from the list, and only that one', async () => {
    const category = await fx.category();
    const kept = await fx.product(category, { price: 100_000 });
    const dropped = await fx.product(category, { price: 200_000 });
    await save([
      { product: kept, salePrice: 90_000 },
      { product: dropped, salePrice: 150_000 },
    ]);
    await save([{ product: kept, salePrice: 90_000 }]);

    expect(await pricesOf(dropped)).toEqual({ price: 200_000, oldPrice: null });
    expect(await pricesOf(kept)).toEqual({ price: 90_000, oldPrice: 100_000 });
    expect((await itemsOf()).map((item) => item.productId)).toEqual([kept.id]);
  });

  it.each([
    ['equal to', 100_000],
    ['above', 120_000],
  ])(
    'refuses a sale price %s the regular price, writing nothing',
    async (_label, salePrice) => {
      const category = await fx.category();
      const ok = await fx.product(category, { price: 50_000 });
      const bad = await fx.product(category, { price: 100_000 });

      const failed = save(
        [
          { product: ok, salePrice: 40_000 },
          { product: bad, salePrice },
        ],
        { title: 'نباید ذخیره شود' },
      );
      await expect(failed).rejects.toBeInstanceOf(CampaignInputError);
      await expect(failed).rejects.toMatchObject({
        errors: [`items.1.salePrice: ${salePriceTooHighMessage(100_000)}`],
      });
      expect(await pricesOf(ok)).toEqual({ price: 50_000, oldPrice: null });
      expect(await itemsOf()).toEqual([]);
      const [row] = await testDb
        .select()
        .from(campaigns)
        .where(eq(campaigns.id, campaignId));
      expect(row.title).toBe('کمپین آزمایشی');
    },
  );

  it('bounds a re-price by the snapshot, not by the sale price it now has', async () => {
    const category = await fx.category();
    const product = await fx.product(category, { price: 100_000 });
    await save([{ product, salePrice: 50_000 }]);
    // 80,000 is above today's 50,000 but below the regular 100,000: allowed.
    await save([{ product, salePrice: 80_000 }]);
    expect(await pricesOf(product)).toEqual({
      price: 80_000,
      oldPrice: 100_000,
    });
    await expect(
      save([{ product, salePrice: 100_000 }]),
    ).rejects.toBeInstanceOf(CampaignInputError);
  });

  it('refuses a new pick that is hidden or gone', async () => {
    const category = await fx.category();
    const hidden = await fx.product(category, { isActive: false });
    const failed = save([
      { product: hidden, salePrice: 1_000 },
      {
        product: { ...hidden, id: '00000000-0000-4000-8000-00000000dead' },
        salePrice: 1_000,
      },
    ]);
    await expect(failed).rejects.toMatchObject({
      errors: [
        `items.0.productId: ${CAMPAIGN_PRODUCT_UNAVAILABLE}`,
        `items.1.productId: ${CAMPAIGN_PRODUCT_UNAVAILABLE}`,
      ],
    });
  });

  it('keeps a pick hidden after it joined, so its snapshot is not orphaned', async () => {
    const category = await fx.category();
    const product = await fx.product(category, { price: 100_000 });
    await save([{ product, salePrice: 60_000 }]);
    await testDb
      .update(products)
      .set({ isActive: false })
      .where(eq(products.id, product.id));
    await save([{ product, salePrice: 55_000 }]);
    expect(await pricesOf(product)).toEqual({
      price: 55_000,
      oldPrice: 100_000,
    });
  });

  describe('the product form while a product is on sale', () => {
    it('refuses a changed price or «was» price, and takes an unchanged one', async () => {
      const category = await fx.category();
      const product = await fx.product(category, { price: 100_000 });
      await save([{ product, salePrice: 70_000 }]);

      await expect(
        ProductDao.update(product.id, { price: 65_000, oldPrice: 100_000 }),
      ).rejects.toBeInstanceOf(ProductOnSaleError);
      await expect(
        ProductDao.update(product.id, { price: 70_000, oldPrice: null }),
      ).rejects.toBeInstanceOf(ProductOnSaleError);
      // The form round-trips the price on every save: an unchanged one passes.
      const updated = await ProductDao.update(product.id, {
        title: 'عنوان تازه',
        price: 70_000,
        oldPrice: 100_000,
      });
      expect(updated?.title).toBe('عنوان تازه');
      expect(await pricesOf(product)).toEqual({
        price: 70_000,
        oldPrice: 100_000,
      });
    });

    it('a form opened during the sale, saved after it ended, keeps the regular price', async () => {
      const category = await fx.category();
      const product = await fx.product(category, { price: 100_000 });
      await save([{ product, salePrice: 70_000 }]);
      // The edit page loads the sale price (read-only) and sends it back.
      const loaded = { price: 70_000, oldPrice: 100_000 };
      await endCampaign();

      const updated = await ProductDao.update(
        product.id,
        { title: 'عنوان تازه', ...loaded },
        undefined,
        loaded,
      );
      expect(updated?.title).toBe('عنوان تازه');
      expect(await pricesOf(product)).toEqual({
        price: 100_000,
        oldPrice: null,
      });
    });

    it('refuses a price edit made on a form whose price has moved since', async () => {
      const category = await fx.category();
      const product = await fx.product(category, { price: 100_000 });
      const loaded = { price: 100_000, oldPrice: null };
      await save([{ product, salePrice: 70_000 }]);
      await endCampaign();
      await save([{ product, salePrice: 80_000 }]);

      await expect(
        ProductDao.update(
          product.id,
          { price: 90_000, oldPrice: null },
          undefined,
          loaded,
        ),
      ).rejects.toBeInstanceOf(PriceConflictError);
      expect(await pricesOf(product)).toEqual({
        price: 80_000,
        oldPrice: 100_000,
      });
    });

    it('lets the price be edited again once the campaign lets go', async () => {
      const category = await fx.category();
      const product = await fx.product(category, { price: 100_000 });
      await save([{ product, salePrice: 70_000 }]);
      await endCampaign();
      await ProductDao.update(product.id, { price: 110_000, oldPrice: null });
      expect(await pricesOf(product)).toEqual({
        price: 110_000,
        oldPrice: null,
      });
    });
  });

  it('keeps a product on one campaign at most (the database refuses a second snapshot)', async () => {
    const category = await fx.category();
    const product = await fx.product(category, { price: 100_000 });
    await save([{ product, salePrice: 70_000 }]);
    const [other] = await testDb
      .insert(campaigns)
      .values({
        title: 'دیگری',
        subtitle: 'دیگری',
        ctaLabel: 'دیگری',
        startsAt: new Date(Date.now() - HOUR),
        endsAt: new Date(Date.now() + HOUR),
      })
      .returning();
    try {
      await expect(
        testDb.insert(campaignProducts).values({
          campaignId: other.id,
          productId: product.id,
          position: 0,
          // The sale price, as a racing second first-save would have read it.
          regularPrice: 70_000,
        }),
      ).rejects.toMatchObject({
        cause: { constraint: 'campaign_products_product_unique' },
      });
    } finally {
      await testDb.delete(campaigns).where(eq(campaigns.id, other.id));
    }
  });

  it('drops a product from the campaign when the product is deleted', async () => {
    const category = await fx.category();
    const product = await fx.product(category, { price: 100_000 });
    await save([{ product, salePrice: 70_000 }]);
    await testDb.delete(products).where(eq(products.id, product.id));
    expect(await itemsOf()).toEqual([]);
  });

  it('lists the admin page rows with their regular prices', async () => {
    const category = await fx.category();
    const product = await fx.product(category, { price: 100_000, stock: 0 });
    await save([{ product, salePrice: 70_000 }]);
    const { campaign, items } = await getAdminCampaign();
    expect(campaign?.id).toBe(campaignId);
    expect(items).toEqual([
      {
        productId: product.id,
        title: product.title,
        slug: product.slug,
        salePrice: 70_000,
        regularPrice: 100_000,
        isActive: true,
        stock: 0,
      },
    ]);
  });

  describe('the storefront reading', () => {
    it('lists picks in order, a family once by its head, sold-out last, hidden dropped', async () => {
      const category = await fx.category();
      const soldOut = await fx.product(category, { price: 10_000, stock: 0 });
      const head = await fx.product(category, {
        price: 20_000,
        stock: 3,
        variantLabel: 'کوچک',
      });
      const member = await fx.product(category, {
        price: 30_000,
        stock: 3,
        variantOf: head.id,
        variantLabel: 'بزرگ',
      });
      const plain = await fx.product(category, { price: 40_000, stock: 3 });
      const hidden = await fx.product(category, {
        price: 50_000,
        stock: 3,
        isActive: false,
      });

      const cards = await campaignCards([
        soldOut.id,
        member.id,
        plain.id,
        head.id,
        hidden.id,
      ]);
      expect(cards.map((card) => card.id)).toEqual([
        head.id,
        plain.id,
        soldOut.id,
      ]);
    });

    it('is live only inside the window with the switch on', async () => {
      const category = await fx.category();
      const product = await fx.product(category, { price: 100_000 });
      await save([{ product, salePrice: 70_000 }], {
        startsAt: '2026-01-01T00:00',
        endsAt: '2026-01-08T00:00',
      });
      const inside = new Date('2026-01-03T00:00:00Z');
      const live = await loadLiveCampaign(inside);
      expect(live?.campaign.id).toBe(campaignId);
      expect(live?.cards.map((card) => card.id)).toEqual([product.id]);
      expect(
        await loadLiveCampaign(new Date('2026-01-07T20:30:00Z')),
      ).toBeNull();
      await save([{ product, salePrice: 70_000 }], {
        isEnabled: false,
        startsAt: '2026-01-01T00:00',
        endsAt: '2026-01-08T00:00',
      });
      expect(await loadLiveCampaign(inside)).toBeNull();
    });
  });
});
