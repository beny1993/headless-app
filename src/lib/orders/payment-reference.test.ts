import { describe, expect, it } from 'vitest';
import { PAYMENT_METHODS } from '@/lib/orders/order-status';
import {
  CARD_TO_CARD_REFERENCE_DIGITS,
  cardToCardReference,
  paymentReference,
} from '@/lib/orders/payment-reference';

const ID = '3f9a2c1b-7d4e-4a10-9b2c-5e6f7a8b9c0d';

describe('cardToCardReference', () => {
  it('is ten ASCII digits', () => {
    expect(cardToCardReference(ID)).toMatch(
      new RegExp(`^\\d{${CARD_TO_CARD_REFERENCE_DIGITS}}$`),
    );
  });

  it('is the same every time for the same payment', () => {
    expect(cardToCardReference(ID)).toBe(cardToCardReference(ID));
    expect(cardToCardReference(ID.toUpperCase())).toBe(cardToCardReference(ID));
  });

  it('pins the derivation, so a reference read out yesterday still matches', () => {
    // 0x3f9a2c1b7d4e4a1 mod 10^10
    expect(cardToCardReference(ID)).toBe(
      (BigInt('0x3f9a2c1b7d4e4a1') % 10_000_000_000n)
        .toString()
        .padStart(10, '0'),
    );
  });

  it('pads a small value with leading zeros', () => {
    // The leading 15 hex digits are 0x400: the version nibble alone.
    expect(cardToCardReference('00000000-0000-4000-8000-000000000000')).toBe(
      '0000001024',
    );
  });

  it('gives different payments different references', () => {
    const refs = new Set(
      Array.from({ length: 2000 }, () =>
        cardToCardReference(crypto.randomUUID()),
      ),
    );
    expect(refs.size).toBe(2000);
  });

  it.each(['', 'not-a-uuid', 'zzzzzzzz-zzzz-4zzz-8zzz-zzzzzzzzzzzz'])(
    'throws on %j rather than minting a reference from nothing',
    (id) => {
      expect(() => cardToCardReference(id)).toThrow();
    },
  );
});

describe('paymentReference', () => {
  it('mints the shop’s own for card to card, whatever the row holds', () => {
    expect(
      paymentReference({ id: ID, method: PAYMENT_METHODS.COD, refId: null }),
    ).toBe(cardToCardReference(ID));
  });

  it('is Zarinpal’s ref id for an online payment, and null before verify', () => {
    expect(
      paymentReference({
        id: ID,
        method: PAYMENT_METHODS.ZARINPAL,
        refId: '201234567',
      }),
    ).toBe('201234567');
    expect(
      paymentReference({
        id: ID,
        method: PAYMENT_METHODS.ZARINPAL,
        refId: null,
      }),
    ).toBeNull();
  });
});
