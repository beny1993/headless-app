// The sale campaign's shared contract — client-safe, imported by the admin form,
// the Hono route and the storefront alike, so the rules the form checks are the
// rules the API enforces (derive, never mirror).
//
// Times: the admin types Tehran wall-clock («۶ آذر، ساعت ۰۰:۰۰») into
// `datetime-local` inputs. Iran has kept a fixed +03:30 since it dropped
// daylight saving in 2022, so the conversion is one constant offset, no
// timezone database. The database stores UTC instants; the end is EXCLUSIVE —
// a campaign ending «۱۳ آذر ۰۰:۰۰» is over at that instant, so «تا آخر ۱۲ آذر»
// needs no 23:59:59. Either time may be left blank (Benyamin, 2026-11-28: the
// campaign doubles as an always-on discount): no start is live from the moment
// it is switched on, no end runs until the admin ends it.
import { SITE_FULL_NAME } from '@/constants';
import { z } from 'zod';
import { formatJalaliDayMonth, toPersianDigits } from '@/lib/format';
import { blankableText, boundedText } from '@/lib/validation/text';

/** Iran Standard Time, fixed since 2022 (no DST). */
export const TEHRAN_OFFSET = '+03:30';
const TEHRAN_OFFSET_MS = (3 * 60 + 30) * 60 * 1000;

/**
 * Cards on one `/sale` page. A campaign takes any number of products
 * (Benyamin, 2026-11-23); past this many, `/sale` pages them, which also
 * bounds the live countdown chips ticking on one screen.
 */
export const SALE_PAGE_SIZE = 24;

/**
 * A card shows its discount as a percent only from this much up: «٪۱ تخفیف»
 * reads as a joke, and the plain «تخفیف» pill still marks the price.
 */
export const MIN_BADGE_PERCENT = 5;

export const CAMPAIGN_MESSAGES = {
  dateTime: 'تاریخ و ساعت نامعتبر است.',
  window: 'پایان کمپین باید بعد از شروع آن باشد.',
  product: 'محصول نامعتبر است.',
  duplicate: 'این محصول دو بار در کمپین آمده است.',
  salePrice: 'قیمت حراج باید عددی صحیح و بزرگ‌تر از صفر باشد (تومان).',
} as const;

/** `YYYY-MM-DDTHH:mm`, what a `datetime-local` input gives and takes. */
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** A Tehran wall-clock `YYYY-MM-DDTHH:mm` as the instant it names, or `null`. */
export function tehranLocalToDate(local: string): Date | null {
  if (!LOCAL_DATE_TIME.test(local)) return null;
  const date = new Date(`${local}:00${TEHRAN_OFFSET}`);
  if (Number.isNaN(date.getTime())) return null;
  // `Date` rolls an impossible day over (02-30 → 03-02); refuse it instead.
  return dateToTehranLocal(date) === local ? date : null;
}

/** An instant as the Tehran wall-clock `YYYY-MM-DDTHH:mm` an input shows. */
export function dateToTehranLocal(date: Date): string {
  return new Date(date.getTime() + TEHRAN_OFFSET_MS).toISOString().slice(0, 16);
}

/** A `datetime-local` value, or `''` for no time at all (→ `null`). */
const tehranDateTime = z
  .string({ error: CAMPAIGN_MESSAGES.dateTime })
  .transform((value, ctx) => {
    if (value === '') return null;
    const date = tehranLocalToDate(value);
    if (!date) {
      ctx.addIssue({ code: 'custom', message: CAMPAIGN_MESSAGES.dateTime });
      return z.NEVER;
    }
    return date;
  });

const salePrice = z
  .number({ error: CAMPAIGN_MESSAGES.salePrice })
  .int(CAMPAIGN_MESSAGES.salePrice)
  .positive(CAMPAIGN_MESSAGES.salePrice)
  .max(Number.MAX_SAFE_INTEGER, CAMPAIGN_MESSAGES.salePrice);

export const campaignItemInputSchema = z.object({
  productId: z.uuid({ error: CAMPAIGN_MESSAGES.product }),
  salePrice,
});

/**
 * The admin save body: the whole campaign, items in `/sale` order. Whether
 * each sale price is below its product's regular price needs the product, so
 * that rule lives server-side in `src/logic/admin/campaign.ts`.
 */
export const campaignInputSchema = z
  .object({
    isEnabled: z.boolean(),
    title: boundedText(80),
    subtitle: boundedText(200),
    ctaLabel: boundedText(40),
    /** The tag on the strip and the banner; blank shows none. */
    badgeLabel: blankableText(30),
    showCountdown: z.boolean(),
    startsAt: tehranDateTime,
    endsAt: tehranDateTime,
    // As many products as the admin picks: `/sale` pages them.
    items: z.array(campaignItemInputSchema),
  })
  .superRefine((data, ctx) => {
    if (
      data.startsAt &&
      data.endsAt &&
      data.endsAt.getTime() <= data.startsAt.getTime()
    ) {
      ctx.addIssue({
        code: 'custom',
        message: CAMPAIGN_MESSAGES.window,
        path: ['endsAt'],
      });
    }
    const seen = new Set<string>();
    data.items.forEach((item, index) => {
      if (seen.has(item.productId)) {
        ctx.addIssue({
          code: 'custom',
          message: CAMPAIGN_MESSAGES.duplicate,
          path: ['items', index, 'productId'],
        });
      }
      seen.add(item.productId);
    });
  });

/** What the form sends (strings for the times). */
export type CampaignFormInput = z.input<typeof campaignInputSchema>;
/** What the server works with (instants for the times). */
export type CampaignInput = z.output<typeof campaignInputSchema>;

type Window = {
  isEnabled: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
};

export const CAMPAIGN_STATES = {
  OFF: 'off',
  SCHEDULED: 'scheduled',
  LIVE: 'live',
  ENDED: 'ended',
} as const;
export type CampaignState =
  (typeof CAMPAIGN_STATES)[keyof typeof CAMPAIGN_STATES];

export const CAMPAIGN_STATE_LABELS: Record<CampaignState, string> = {
  off: 'خاموش',
  scheduled: 'زمان‌بندی‌شده',
  live: 'فعال',
  ended: 'تمام‌شده',
};

/**
 * Where the campaign stands at `now`. The end is exclusive; a blank start was
 * never ahead, a blank end never reached.
 */
export function campaignState(
  campaign: Window | null,
  now: Date,
): CampaignState {
  if (!campaign?.isEnabled) return CAMPAIGN_STATES.OFF;
  const at = now.getTime();
  if (campaign.startsAt && at < campaign.startsAt.getTime()) {
    return CAMPAIGN_STATES.SCHEDULED;
  }
  if (campaign.endsAt && at >= campaign.endsAt.getTime()) {
    return CAMPAIGN_STATES.ENDED;
  }
  return CAMPAIGN_STATES.LIVE;
}

/** Whether the banner and `/sale` show at `now`. */
export function isCampaignLive(campaign: Window | null, now: Date): boolean {
  return campaignState(campaign, now) === CAMPAIGN_STATES.LIVE;
}

/**
 * The whole-number percent `oldPrice` → `price` takes off, rounded DOWN so a
 * badge never overstates the discount, or `null` when there is no discount to
 * badge (no «was» price, or under {@link MIN_BADGE_PERCENT}).
 */
export function discountPercent(
  price: number,
  oldPrice: number | null | undefined,
): number | null {
  if (oldPrice == null || oldPrice <= price || price <= 0) return null;
  const percent = Math.floor(((oldPrice - price) * 100) / oldPrice);
  return percent >= MIN_BADGE_PERCENT ? percent : null;
}

/** The biggest badge among `prices`, for the banner's «تا ٪X», or `null`. */
export function bestDiscountPercent(
  prices: readonly { price: number; oldPrice: number | null }[],
): number | null {
  let best: number | null = null;
  for (const { price, oldPrice } of prices) {
    const percent = discountPercent(price, oldPrice);
    if (percent !== null && (best === null || percent > best)) best = percent;
  }
  return best;
}

/**
 * The end the storefront prints and counts down to, or `null` when it prints
 * none: no end at all, or the admin switched the countdown off.
 */
export function shownEnd(campaign: {
  endsAt: Date | null;
  showCountdown: boolean;
}): Date | null {
  return campaign.showCountdown ? campaign.endsAt : null;
}

/**
 * When the sale ends, as the banner says it: «تا پایان ۱۲ آذر» for an end at
 * Tehran midnight (the exclusive end of the 12th is the 13th at 00:00), else
 * «تا ۱۲ آذر، ساعت ۱۸:۰۰». Derived from `endsAt`, never typed into the copy,
 * so moving the end moves the banner.
 */
export function campaignEndLabel(endsAt: Date): string {
  const time = dateToTehranLocal(endsAt).slice(11);
  if (time === '00:00') {
    return `تا پایان ${formatJalaliDayMonth(new Date(endsAt.getTime() - 1))}`;
  }
  return `تا ${formatJalaliDayMonth(endsAt)}، ساعت ${toPersianDigits(time)}`;
}

/** The copy a fresh campaign starts with, for the admin's first save. */
export const CAMPAIGN_DEFAULTS = {
  title: `حراج ویژه ${SITE_FULL_NAME}`,
  subtitle: 'تخفیف ویژه روی محصولات منتخب',
  ctaLabel: 'دیدن تخفیف‌ها',
  badgeLabel: '',
  showCountdown: true,
  // No window: live from the save, until «پایان کمپین».
  startsAt: '',
  endsAt: '',
} as const;

// ── Countdown ───────────────────────────────────────────────────────────────

/** What is left of the campaign, in whole units; never negative. */
export type CountdownParts = {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
};

/**
 * Time left until `endsAt`, counted from `now` (ms since the epoch), floored to
 * the whole second. `null` once the end is reached: the end is exclusive, so
 * at `endsAt` itself the campaign is already over.
 */
export function countdownParts(
  endsAt: Date,
  now: number,
): CountdownParts | null {
  const left = Math.floor((endsAt.getTime() - now) / 1000);
  if (!Number.isFinite(left) || left <= 0) return null;
  return {
    days: Math.floor(left / 86_400),
    hours: Math.floor((left % 86_400) / 3_600),
    minutes: Math.floor((left % 3_600) / 60),
    seconds: left % 60,
  };
}

const pad2 = (value: number) => toPersianDigits(String(value).padStart(2, '0'));

/**
 * The countdown as one short line, for a card's chip: «۲ روز و ۰۵:۱۲:۳۳», or
 * «۰۵:۱۲:۳۳» on the last day. Persian digits, through `format.ts`'s mapping.
 */
export function formatCountdown(parts: CountdownParts): string {
  const clock = `${pad2(parts.hours)}:${pad2(parts.minutes)}:${pad2(parts.seconds)}`;
  return parts.days > 0
    ? `${toPersianDigits(parts.days)} روز و ${clock}`
    : clock;
}

/** The same time left, said in words for a screen reader. */
export function countdownLabel(parts: CountdownParts): string {
  const said = [
    parts.days > 0 && `${toPersianDigits(parts.days)} روز`,
    parts.hours > 0 && `${toPersianDigits(parts.hours)} ساعت`,
    parts.minutes > 0 && `${toPersianDigits(parts.minutes)} دقیقه`,
    parts.days === 0 &&
      parts.hours === 0 &&
      `${toPersianDigits(parts.seconds)} ثانیه`,
  ].filter(Boolean);
  return `${said.join(' و ')} تا پایان حراج`;
}
