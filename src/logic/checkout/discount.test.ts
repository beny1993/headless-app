import { describe, expect, it } from 'vitest';
import type { DiscountCode } from '@/db/schema/discounts';
import {
  DISCOUNT_EXPIRED,
  DISCOUNT_EXHAUSTED,
  DISCOUNT_FIELD,
  DISCOUNT_INACTIVE,
  DISCOUNT_SALE_ONLY,
  DISCOUNT_UNKNOWN,
  assertDiscountApplicable,
  belowMinimumMessage,
  belowMinimumWithSaleMessage,
} from './discount';

const NOW = new Date('2026-11-27T10:00:00Z');

const code = (over: Partial<DiscountCode> = {}): DiscountCode => ({
  id: '00000000-0000-4000-8000-000000000001',
  code: 'SAVE10',
  type: 'percent',
  value: 10,
  expiresAt: null,
  usageLimit: null,
  usageCount: 0,
  minOrderAmount: 0,
  isActive: true,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as { field: string; message: string };
  }
  throw new Error('expected a refusal');
};

describe('assertDiscountApplicable', () => {
  it('returns an applicable code', () => {
    const row = code();
    expect(assertDiscountApplicable(row, 100_000, NOW, false)).toBe(row);
    expect(assertDiscountApplicable(row, 100_000, NOW, true)).toBe(row);
  });

  it.each([
    ['unknown', null, DISCOUNT_UNKNOWN],
    ['inactive', code({ isActive: false }), DISCOUNT_INACTIVE],
    ['expired', code({ expiresAt: NOW }), DISCOUNT_EXPIRED],
    ['exhausted', code({ usageLimit: 3, usageCount: 3 }), DISCOUNT_EXHAUSTED],
  ])('refuses an %s code on the code field', (_label, row, message) => {
    expect(
      refusal(() => assertDiscountApplicable(row, 100_000, NOW, false)),
    ).toMatchObject({ field: DISCOUNT_FIELD, message });
  });

  it('says a cart of sale items only has nothing for a code', () => {
    expect(
      refusal(() => assertDiscountApplicable(code(), 0, NOW, true)),
    ).toMatchObject({ field: DISCOUNT_FIELD, message: DISCOUNT_SALE_ONLY });
  });

  it('says why a code is dead before blaming the sale items', () => {
    expect(
      refusal(() =>
        assertDiscountApplicable(code({ isActive: false }), 0, NOW, true),
      ).message,
    ).toBe(DISCOUNT_INACTIVE);
  });

  it('does not call an empty cart with no sale items «all on sale»', () => {
    // A preview whose lines all went missing: nothing to discount, no refusal.
    expect(assertDiscountApplicable(code(), 0, NOW, false)).toBeTruthy();
    expect(
      refusal(() =>
        assertDiscountApplicable(code({ minOrderAmount: 1 }), 0, NOW, false),
      ).message,
    ).toBe(belowMinimumMessage(1));
  });

  it('says the minimum leaves sale items out when the cart has some', () => {
    const row = code({ minOrderAmount: 150_000 });
    expect(
      refusal(() => assertDiscountApplicable(row, 100_000, NOW, true)).message,
    ).toBe(belowMinimumWithSaleMessage(150_000));
    expect(
      refusal(() => assertDiscountApplicable(row, 100_000, NOW, false)).message,
    ).toBe(belowMinimumMessage(150_000));
    expect(assertDiscountApplicable(row, 150_000, NOW, true)).toBe(row);
  });
});
