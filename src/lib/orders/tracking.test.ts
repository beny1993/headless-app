import { describe, expect, it } from 'vitest';
import { DELIVERY_METHODS } from '@/lib/orders/delivery-method';
import {
  normalizeTrackingCode,
  requiresTrackingCode,
  TRACKING_CODE_INVALID_MESSAGE,
  TRACKING_CODE_MAX,
  TRACKING_CODE_MIN,
  trackingCodeSchema,
} from '@/lib/orders/tracking';

const parse = (value: unknown) => trackingCodeSchema.safeParse(value);

describe('normalizeTrackingCode', () => {
  it('folds Persian and Arabic digits to ASCII', () => {
    expect(normalizeTrackingCode('۱۲۳۴٥٦٧٨')).toBe('12345678');
  });

  it('drops the spaces, dashes and underscores a printed slip groups it with', () => {
    expect(normalizeTrackingCode(' 1234-5678_9012 3456 ')).toBe(
      '1234567890123456',
    );
  });

  it('drops a zero-width non-joiner and direction marks pasted along', () => {
    const zwnj = String.fromCharCode(0x200c);
    const rlm = String.fromCharCode(0x200f);
    expect(normalizeTrackingCode(`${rlm}1234${zwnj}5678`)).toBe('12345678');
  });

  it('upper-cases an international code', () => {
    expect(normalizeTrackingCode('rr123456789ir')).toBe('RR123456789IR');
  });
});

describe('trackingCodeSchema', () => {
  it('accepts a domestic code of digits, folded', () => {
    expect(parse('۱۲۳۴ ۵۶۷۸ ۹۰۱۲ ۳۴۵۶ ۷۸۹۰ ۱۲۳۴')).toEqual({
      success: true,
      data: '123456789012345678901234',
    });
  });

  it('accepts an international code', () => {
    expect(parse('RR 123 456 789 IR').data).toBe('RR123456789IR');
  });

  it.each([undefined, '', '   ', ' - '])(
    'reads %j as no code at all',
    (value) => {
      expect(parse(value)).toEqual({ success: true, data: undefined });
    },
  );

  it('takes a code at exactly the bounds', () => {
    expect(parse('1'.repeat(TRACKING_CODE_MIN)).success).toBe(true);
    expect(parse('1'.repeat(TRACKING_CODE_MAX)).success).toBe(true);
  });

  it.each([
    ['one short of the minimum', '1'.repeat(TRACKING_CODE_MIN - 1)],
    ['one past the cap', '1'.repeat(TRACKING_CODE_MAX + 1)],
    ['Persian letters', 'کدرهگیری۱۲۳۴۵'],
    ['punctuation', '1234.5678/90'],
    ['a NUL', `12345678${String.fromCharCode(0)}`],
    ['a bidi override', `1234${String.fromCharCode(0x202e)}5678`],
  ])('refuses %s, in Persian', (_, value) => {
    const result = parse(value);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      TRACKING_CODE_INVALID_MESSAGE,
    );
  });

  it('refuses a value that is not a string', () => {
    expect(parse(12345678).success).toBe(false);
  });
});

describe('requiresTrackingCode', () => {
  it('asks a post order for one and never a courier ride', () => {
    expect(requiresTrackingCode(DELIVERY_METHODS.POST)).toBe(true);
    expect(requiresTrackingCode(DELIVERY_METHODS.COURIER)).toBe(false);
  });
});
