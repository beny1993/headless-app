// Needs a live database — see src/db/test-db.ts. A sale card is built from the
// family's card query and the picked row together; only real rows show which
// price ends up printed. The products are `test-…` fixtures, priced the way a
// campaign save leaves them (sale price, regular price as the «was»).
import { afterEach, describe, expect, it } from 'vitest';
import { databaseReachable, importWithDb } from '@/db/test-db';
import { OrderFixtures } from '@/db/order-test-fixtures';
import { discountPercent } from '@/lib/campaign/campaign';
import { cardPrice } from '@/features/storefront/product/card-price';

const { campaignCards } = await importWithDb(() => import('./campaign'));

describe.skipIf(!databaseReachable)('campaignCards', () => {
  const fx = new OrderFixtures();
  afterEach(() => fx.cleanup());

  it('prints a picked family member at its own sale price, «was» and percent', async () => {
    const category = await fx.category();
    const small = await fx.product(category, {
      price: 100_000,
      stock: 3,
      variantLabel: 'کوچک',
    });
    const large = await fx.product(category, {
      price: 240_000,
      oldPrice: 300_000,
      stock: 3,
      variantOf: small.id,
      variantLabel: 'بزرگ',
    });

    const [card, ...rest] = await campaignCards([large.id]);
    expect(rest).toEqual([]);
    expect(cardPrice(card)).toEqual({ price: 240_000, oldPrice: 300_000 });
    expect(discountPercent(240_000, 300_000)).toBe(20);
    // Names the size on sale, and opens it on the family's page.
    expect(card.title).toBe(`${large.title} — بزرگ`);
    expect(card.familyOpenSlug).toBe(large.slug);
  });

  it('prints a picked head at its own price, not the family minimum', async () => {
    const category = await fx.category();
    const head = await fx.product(category, {
      price: 160_000,
      oldPrice: 200_000,
      stock: 3,
      variantLabel: 'بزرگ',
    });
    await fx.product(category, {
      price: 90_000,
      stock: 3,
      variantOf: head.id,
      variantLabel: 'کوچک',
    });

    const [card] = await campaignCards([head.id]);
    expect(cardPrice(card)).toEqual({ price: 160_000, oldPrice: 200_000 });
    expect(card.familyOpenSlug).toBe(head.slug);
  });

  it('marks a picked member sold out by its own stock, not the family’s', async () => {
    const category = await fx.category();
    const head = await fx.product(category, { stock: 3, variantLabel: 'الف' });
    const member = await fx.product(category, {
      price: 80_000,
      oldPrice: 100_000,
      stock: 0,
      variantOf: head.id,
      variantLabel: 'ب',
    });
    const [card] = await campaignCards([member.id]);
    expect(card.familyInStock).toBe(false);
  });

  it('leaves a standalone product’s card as the shop prints it', async () => {
    const category = await fx.category();
    const plain = await fx.product(category, {
      price: 70_000,
      oldPrice: 100_000,
    });
    const [card] = await campaignCards([plain.id]);
    expect(cardPrice(card)).toEqual({ price: 70_000, oldPrice: 100_000 });
    expect(card.title).toBe(plain.title);
    expect(card.familyOpenSlug).toBe(plain.slug);
  });
});
