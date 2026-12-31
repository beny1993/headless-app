import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_DEFAULTS,
  CAMPAIGN_MESSAGES,
  bestDiscountPercent,
  campaignEndLabel,
  campaignInputSchema,
  campaignState,
  countdownLabel,
  countdownParts,
  dateToTehranLocal,
  discountPercent,
  formatCountdown,
  isCampaignLive,
  shownEnd,
  tehranLocalToDate,
} from './campaign';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const valid = {
  isEnabled: true,
  title: 'بلک فرایدی اسموکی',
  subtitle: 'تخفیف ویژه',
  ctaLabel: 'دیدن تخفیف‌ها',
  badgeLabel: 'بلک فرایدی',
  showCountdown: true,
  startsAt: '2026-11-27T00:00',
  endsAt: '2026-12-04T00:00',
  items: [{ productId: id(1), salePrice: 199_000 }],
};

const messages = (input: unknown) => {
  const parsed = campaignInputSchema.safeParse(input);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => [issue.path.join('.'), issue.message]);
};

describe('tehranLocalToDate / dateToTehranLocal', () => {
  it('reads a Tehran wall-clock time at the fixed +03:30 offset', () => {
    expect(tehranLocalToDate('2026-11-27T00:00')?.toISOString()).toBe(
      '2026-11-26T20:30:00.000Z',
    );
  });

  it('round-trips an instant to the input text', () => {
    expect(dateToTehranLocal(new Date('2026-11-26T20:30:00Z'))).toBe(
      '2026-11-27T00:00',
    );
    expect(dateToTehranLocal(new Date('2026-12-03T20:29:00Z'))).toBe(
      '2026-12-03T23:59',
    );
  });

  it.each([
    '',
    '2026-11-27',
    '2026-11-27 00:00',
    '2026-11-27T00:00:00',
    '2026-02-30T00:00',
    '2026-13-01T00:00',
    '2026-11-27T24:00',
    '۲۰۲۶-۱۱-۲۷T00:00',
  ])('refuses %j', (text) => {
    expect(tehranLocalToDate(text)).toBeNull();
  });
});

describe('campaignInputSchema', () => {
  it('accepts a whole campaign and turns its times into instants', () => {
    const parsed = campaignInputSchema.parse(valid);
    expect(parsed.startsAt).toEqual(new Date('2026-11-26T20:30:00Z'));
    expect(parsed.endsAt).toEqual(new Date('2026-12-03T20:30:00Z'));
  });

  it('takes a blank start or end as no bound (null)', () => {
    const open = campaignInputSchema.parse({
      ...valid,
      startsAt: '',
      endsAt: '',
    });
    expect(open.startsAt).toBeNull();
    expect(open.endsAt).toBeNull();
    expect(
      campaignInputSchema.parse({ ...valid, startsAt: '' }).endsAt,
    ).toEqual(new Date('2026-12-03T20:30:00Z'));
  });

  it.each([
    ['no start', { startsAt: '', endsAt: '2020-01-01T00:00' }],
    ['no end', { startsAt: '2030-01-01T00:00', endsAt: '' }],
  ])('checks the order of the window only with both ends (%s)', (_l, times) => {
    expect(messages({ ...valid, ...times })).toEqual([]);
  });

  it('takes a blank badge, trims one, and caps it', () => {
    expect(
      campaignInputSchema.parse({ ...valid, badgeLabel: '' }).badgeLabel,
    ).toBe('');
    expect(
      campaignInputSchema.parse({ ...valid, badgeLabel: '  حراج  ' })
        .badgeLabel,
    ).toBe('حراج');
    expect(messages({ ...valid, badgeLabel: 'ب'.repeat(31) })).toHaveLength(1);
  });

  it('needs the countdown switch said, as a boolean', () => {
    expect(messages({ ...valid, showCountdown: 'yes' })).toHaveLength(1);
    const { showCountdown: _omitted, ...withoutSwitch } = valid;
    expect(messages(withoutSwitch)).toHaveLength(1);
  });

  it('accepts an empty product list (a campaign being set up)', () => {
    expect(messages({ ...valid, items: [] })).toEqual([]);
  });

  it('starts from defaults the schema itself accepts', () => {
    expect(
      messages({ isEnabled: false, ...CAMPAIGN_DEFAULTS, items: [] }),
    ).toEqual([]);
  });

  it.each([
    ['equal to', '2026-11-27T00:00'],
    ['before', '2026-11-26T23:59'],
  ])('refuses an end %s the start, on the end field', (_label, endsAt) => {
    expect(messages({ ...valid, endsAt })).toEqual([
      ['endsAt', CAMPAIGN_MESSAGES.window],
    ]);
  });

  it('refuses an unreadable time in Persian, on its own field', () => {
    expect(messages({ ...valid, startsAt: 'فردا' })).toEqual([
      ['startsAt', CAMPAIGN_MESSAGES.dateTime],
    ]);
  });

  it('names the second listing of a product as the duplicate', () => {
    expect(
      messages({
        ...valid,
        items: [
          { productId: id(1), salePrice: 10 },
          { productId: id(2), salePrice: 10 },
          { productId: id(1), salePrice: 20 },
        ],
      }),
    ).toEqual([['items.2.productId', CAMPAIGN_MESSAGES.duplicate]]);
  });

  it('takes as many products as the admin picks (no cap)', () => {
    const items = Array.from({ length: 500 }, (_, i) => ({
      productId: id(i + 1),
      salePrice: 1,
    }));
    expect(messages({ ...valid, items })).toEqual([]);
  });

  it.each([0, -1, 1.5, Number.NaN, '1000', Number.MAX_SAFE_INTEGER + 1])(
    'refuses a sale price of %j',
    (salePrice) => {
      const found = messages({
        ...valid,
        items: [{ productId: id(1), salePrice }],
      });
      // One check or two may fire (an unsafe number is also not an int); all
      // of them say the one Persian sentence on the one field.
      expect(found.length).toBeGreaterThan(0);
      for (const issue of found) {
        expect(issue).toEqual([
          'items.0.salePrice',
          CAMPAIGN_MESSAGES.salePrice,
        ]);
      }
    },
  );

  it('refuses a product id that is not a uuid', () => {
    expect(
      messages({ ...valid, items: [{ productId: 'x', salePrice: 1 }] }),
    ).toEqual([['items.0.productId', CAMPAIGN_MESSAGES.product]]);
  });

  it('refuses blank copy', () => {
    expect(messages({ ...valid, title: '   ' }).map(([path]) => path)).toEqual([
      'title',
    ]);
  });

  it('strips what it does not know (no mass assignment)', () => {
    const parsed = campaignInputSchema.parse({ ...valid, id: id(9) });
    expect(parsed).not.toHaveProperty('id');
  });
});

describe('campaignState / isCampaignLive', () => {
  const window = {
    isEnabled: true,
    startsAt: new Date('2026-11-26T20:30:00Z'),
    endsAt: new Date('2026-12-03T20:30:00Z'),
  };
  const at = (iso: string) => new Date(iso);

  it.each([
    ['2026-11-26T20:29:59.999Z', 'scheduled', false],
    ['2026-11-26T20:30:00.000Z', 'live', true],
    ['2026-12-03T20:29:59.999Z', 'live', true],
    ['2026-12-03T20:30:00.000Z', 'ended', false],
  ])('at %s is %s (start inclusive, end exclusive)', (now, state, live) => {
    expect(campaignState(window, at(now))).toBe(state);
    expect(isCampaignLive(window, at(now))).toBe(live);
  });

  it('is off when switched off, whatever the clock', () => {
    const off = { ...window, isEnabled: false };
    expect(campaignState(off, at('2026-11-30T00:00:00Z'))).toBe('off');
    expect(isCampaignLive(off, at('2026-11-30T00:00:00Z'))).toBe(false);
  });

  it('is off when there is no campaign', () => {
    expect(campaignState(null, new Date())).toBe('off');
  });

  it.each([
    ['1990-01-01T00:00:00Z'],
    ['2026-11-30T00:00:00Z'],
    ['2090-01-01T00:00:00Z'],
  ])('with no dates is live at %s (an always-on sale)', (now) => {
    const always = { isEnabled: true, startsAt: null, endsAt: null };
    expect(campaignState(always, at(now))).toBe('live');
  });

  it('with no start is live until its end', () => {
    const noStart = { ...window, startsAt: null };
    expect(campaignState(noStart, at('1990-01-01T00:00:00Z'))).toBe('live');
    expect(campaignState(noStart, at('2026-12-03T20:30:00Z'))).toBe('ended');
  });

  it('with no end is scheduled until its start, then never ends', () => {
    const noEnd = { ...window, endsAt: null };
    expect(campaignState(noEnd, at('2026-11-26T20:29:59Z'))).toBe('scheduled');
    expect(campaignState(noEnd, at('2090-01-01T00:00:00Z'))).toBe('live');
  });

  it('is still off when switched off with no dates', () => {
    expect(
      campaignState(
        { isEnabled: false, startsAt: null, endsAt: null },
        new Date(),
      ),
    ).toBe('off');
  });
});

describe('shownEnd', () => {
  const end = new Date('2026-12-03T20:30:00Z');

  it('is the end while the countdown is on', () => {
    expect(shownEnd({ endsAt: end, showCountdown: true })).toBe(end);
  });

  it('is nothing when the countdown is off, or there is no end', () => {
    expect(shownEnd({ endsAt: end, showCountdown: false })).toBeNull();
    expect(shownEnd({ endsAt: null, showCountdown: true })).toBeNull();
  });
});

describe('discountPercent', () => {
  it.each([
    [80, 100, 20],
    [199_000, 285_000, 30], // 30.17 → 30
    [179_000, 215_000, 16], // 16.74 → 16, never rounded up
    [1, 100, 99], // 99%
    [1, 3, 66],
    [95, 100, 5], // the threshold itself
  ])('%d was %d → %d', (price, oldPrice, percent) => {
    expect(discountPercent(price, oldPrice)).toBe(percent);
  });

  it.each([
    [96, 100], // 4%: under the threshold
    [100, 100],
    [120, 100],
    [100, null],
    [100, undefined],
    [0, 100],
  ])('%d was %j has no badge', (price, oldPrice) => {
    expect(discountPercent(price, oldPrice)).toBeNull();
  });

  it('is exact at a safe-integer scale', () => {
    expect(discountPercent(4_500_000_000, 9_000_000_000)).toBe(50);
  });
});

describe('bestDiscountPercent', () => {
  it('is the biggest badge among the prices', () => {
    expect(
      bestDiscountPercent([
        { price: 90, oldPrice: 100 },
        { price: 60, oldPrice: 100 },
        { price: 100, oldPrice: null },
      ]),
    ).toBe(40);
  });

  it('is null when nothing earns a badge', () => {
    expect(bestDiscountPercent([])).toBeNull();
    expect(bestDiscountPercent([{ price: 99, oldPrice: 100 }])).toBeNull();
  });
});

describe('campaignEndLabel', () => {
  it('says the last day for an end at Tehran midnight', () => {
    expect(campaignEndLabel(new Date('2026-12-03T20:30:00Z'))).toBe(
      'تا پایان ۱۲ آذر',
    );
  });

  it('says the day and the time otherwise, in Persian digits', () => {
    expect(campaignEndLabel(new Date('2026-12-03T14:30:00Z'))).toBe(
      'تا ۱۲ آذر، ساعت ۱۸:۰۰',
    );
  });
});

describe('countdownParts', () => {
  const end = new Date('2026-12-04T00:00:00.000Z');
  const before = (seconds: number) => end.getTime() - seconds * 1000;

  it('splits what is left into days, hours, minutes and seconds', () => {
    const left = 2 * 86_400 + 5 * 3_600 + 12 * 60 + 33;
    expect(countdownParts(end, before(left))).toEqual({
      days: 2,
      hours: 5,
      minutes: 12,
      seconds: 33,
    });
  });

  it('floors a part-second, so it never shows a second that has passed', () => {
    expect(countdownParts(end, end.getTime() - 1_999)).toEqual({
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 1,
    });
  });

  it('is over at the end itself (exclusive) and after it', () => {
    expect(countdownParts(end, end.getTime())).toBeNull();
    expect(countdownParts(end, end.getTime() - 999)).toBeNull();
    expect(countdownParts(end, end.getTime() + 60_000)).toBeNull();
  });

  it('reads an exact day boundary as whole days', () => {
    expect(countdownParts(end, before(7 * 86_400))).toEqual({
      days: 7,
      hours: 0,
      minutes: 0,
      seconds: 0,
    });
  });

  it('answers null for an invalid date rather than NaN parts', () => {
    expect(countdownParts(new Date('nope'), end.getTime())).toBeNull();
    expect(countdownParts(end, Number.NaN)).toBeNull();
  });
});

describe('formatCountdown', () => {
  it('reads days and a padded clock, in Persian digits', () => {
    expect(formatCountdown({ days: 2, hours: 5, minutes: 2, seconds: 3 })).toBe(
      '۲ روز و ۰۵:۰۲:۰۳',
    );
  });

  it('drops the days on the last day', () => {
    expect(
      formatCountdown({ days: 0, hours: 0, minutes: 9, seconds: 59 }),
    ).toBe('۰۰:۰۹:۵۹');
  });
});

describe('countdownLabel', () => {
  it('says the larger units in words, without the seconds', () => {
    expect(
      countdownLabel({ days: 2, hours: 5, minutes: 12, seconds: 33 }),
    ).toBe('۲ روز و ۵ ساعت و ۱۲ دقیقه تا پایان حراج');
  });

  it('skips a zero unit', () => {
    expect(countdownLabel({ days: 1, hours: 0, minutes: 3, seconds: 0 })).toBe(
      '۱ روز و ۳ دقیقه تا پایان حراج',
    );
  });

  it('says the seconds only in the last minute', () => {
    expect(countdownLabel({ days: 0, hours: 0, minutes: 0, seconds: 42 })).toBe(
      '۴۲ ثانیه تا پایان حراج',
    );
  });
});
