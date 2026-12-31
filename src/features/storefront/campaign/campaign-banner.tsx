import Image from 'next/image';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import type { Campaign } from '@/db/schema/campaigns';
import type { ProductCard } from '@/db/schema/catalog';
import {
  bestDiscountPercent,
  campaignEndLabel,
  shownEnd,
  discountPercent,
} from '@/lib/campaign/campaign';
import { PATHS, productPath } from '@/lib/constant/paths';
import { formatPercent, toPersianDigits } from '@/lib/format';
import { imageSrc } from '@/lib/storage/image-url';
import { cn } from '@/lib/utils';
import { cardPrice } from '@/features/storefront/product/card-price';
import { CampaignCountdown } from './campaign-countdown';

/**
 * The sale campaign's banner — on the home page between the hero and «لحظه‌ها»
 * (`variant="home"`), and as the head of `/sale` (`variant="page"`), so the two
 * read as one campaign.
 *
 * Brand, not a stock Black Friday: no new colour. The "black" is `--ink`, the
 * one accent is terracotta (`--accent-on-dark` on ink, 4.7:1) for the
 * discount figure, and brand blue is kept for the one thing to tap, with ink
 * text (white on `--brand` fails contrast). It sits as a rounded ink panel on
 * the cream page rather than a full-bleed band, so it does not run into the
 * hero's own ink above it.
 *
 * No artwork (Benyamin, 2026-11-21). What carries the panel is the «تا ٪X»
 * figure — the biggest discount a card on `/sale` actually
 * shows (`cardPrice`, so it never promises a percent no card prints) — and, at
 * home, the first picks' own photos as tiles. The end date is derived from
 * `endsAt`, never typed, and so is the live countdown under the subtitle
 * (Benyamin, 2026-11-23: he asked for one after the launch), which counts on
 * from the server's `now` and refreshes the page when the sale ends. The
 * badge, the end label and the countdown are each the admin's to drop
 * (Benyamin, 2026-11-28: an always-on discount has no occasion and no end);
 * a row left with nothing in it is not drawn at all.
 */
export function CampaignBanner({
  campaign,
  cards,
  variant,
  now,
}: {
  campaign: Campaign;
  cards: ProductCard[];
  variant: 'home' | 'page';
  /** The server's `Date.now()` for this render; the countdown starts there. */
  now: number;
}) {
  const inStock = cards.filter((card) => card.familyInStock);
  const best = bestDiscountPercent(inStock.map(cardPrice));
  const tiles = variant === 'home' ? inStock.slice(0, 3) : [];
  const Heading = variant === 'page' ? 'h1' : 'h2';
  const headingId = `campaign-${variant}-title`;
  const end = shownEnd(campaign);

  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        'mx-auto w-full max-w-7xl px-4 sm:px-8',
        variant === 'home' ? 'py-12 sm:py-16' : 'pt-6 pb-6 sm:pt-8',
      )}
      data-campaign-banner={variant}
    >
      <div className="bg-ink relative isolate overflow-hidden rounded-[2rem] text-white">
        <BannerDecoration />

        <div
          className={cn(
            'relative grid items-center gap-8 px-6 sm:px-10 lg:grid-cols-[1.15fr_1fr] lg:gap-12 lg:px-14',
            variant === 'home' ? 'py-10 sm:py-14' : 'py-6 sm:py-8',
          )}
        >
          <div>
            {(campaign.badgeLabel || end) && (
              <div
                className={cn(
                  'flex flex-wrap items-center gap-3',
                  variant === 'home' ? 'mb-5' : 'mb-3',
                )}
              >
                {campaign.badgeLabel && (
                  <span
                    className="bg-accent-strong rounded-full px-3 py-1 text-xs font-bold tracking-wide"
                    data-campaign-badge
                  >
                    {campaign.badgeLabel}
                  </span>
                )}
                {end && (
                  <span className="text-sm text-white/70" data-campaign-end>
                    {campaignEndLabel(end)}
                  </span>
                )}
              </div>
            )}

            {best !== null && (
              // Phones read the figure before the title; from `lg` it moves
              // to the end column, beside the copy.
              <p
                className="mb-3 flex items-baseline gap-2 lg:hidden"
                aria-label={`تا ${formatPercent(best / 100)} تخفیف`}
              >
                <span
                  className="text-lg font-bold text-white/70"
                  aria-hidden="true"
                >
                  تا
                </span>
                <span
                  className="text-accent-on-dark font-black"
                  style={{
                    fontSize:
                      variant === 'home'
                        ? 'clamp(3rem, 14vw, 4.5rem)'
                        : 'clamp(2.5rem, 11vw, 3.25rem)',
                    lineHeight: 1,
                  }}
                  aria-hidden="true"
                >
                  {formatPercent(best / 100)}
                </span>
                <span
                  className="text-lg font-bold text-white/70"
                  aria-hidden="true"
                >
                  تخفیف
                </span>
              </p>
            )}

            <Heading
              id={headingId}
              className={cn(
                'font-black text-balance',
                variant === 'home' ? 'mb-4' : 'mb-2',
              )}
              style={{
                // The sale page's head stays a header, not a second hero: its
                // products start one short scroll below it.
                fontSize:
                  variant === 'home'
                    ? 'clamp(2rem, 4.5vw, 3.25rem)'
                    : 'clamp(1.625rem, 3vw, 2.25rem)',
                lineHeight: 1.25,
              }}
            >
              {campaign.title}
            </Heading>
            <p
              className={cn(
                'max-w-xl text-base leading-relaxed text-pretty text-white/70',
                variant === 'home' ? 'mb-6 sm:text-lg' : 'mb-4',
              )}
            >
              {campaign.subtitle}
            </p>

            {end && (
              <div
                className={cn(
                  'flex flex-wrap items-center gap-x-4 gap-y-2',
                  variant === 'home' ? 'mb-8' : 'mb-4',
                )}
              >
                {/* The timer's own label says it in words, phrase included. */}
                <span
                  className="text-sm font-bold text-white/70"
                  aria-hidden="true"
                >
                  تا پایان حراج
                </span>
                <CampaignCountdown
                  endsAt={end.toISOString()}
                  serverNow={now}
                  variant="tiles"
                  refreshOnEnd
                />
              </div>
            )}

            {variant === 'home' ? (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                <Link
                  href={PATHS.SALE}
                  className="bg-brand hover:bg-brand-hover text-brand-foreground inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-8 font-bold transition-[transform,background-color] duration-200 hover:scale-105 sm:w-auto"
                  data-umami-event="home-campaign-cta-click"
                >
                  {campaign.ctaLabel}
                  <ArrowLeft size={18} aria-hidden="true" />
                </Link>
                <span className="text-sm text-white/60">
                  {toPersianDigits(cards.length)} محصول با قیمت ویژه
                </span>
              </div>
            ) : (
              <p className="text-sm text-white/60">
                {toPersianDigits(cards.length)} محصول با قیمت ویژه · کد تخفیف
                روی کالاهای حراج اعمال نمی‌شود
              </p>
            )}
          </div>

          {(best !== null || tiles.length > 0) && (
            <div
              className={cn(
                'flex-col items-start gap-6 lg:flex lg:items-center',
                tiles.length > 0 ? 'flex' : 'hidden',
              )}
            >
              {best !== null && (
                <p
                  className="hidden items-baseline gap-3 lg:flex"
                  aria-label={`تا ${formatPercent(best / 100)} تخفیف`}
                >
                  <span
                    className="text-xl font-bold text-white/70"
                    aria-hidden="true"
                  >
                    تا
                  </span>
                  <span
                    className="text-accent-on-dark font-black"
                    style={{
                      fontSize:
                        variant === 'home'
                          ? 'clamp(4rem, 11vw, 7.5rem)'
                          : 'clamp(3rem, 6vw, 4.5rem)',
                      lineHeight: 1,
                    }}
                    aria-hidden="true"
                  >
                    {formatPercent(best / 100)}
                  </span>
                  <span
                    className="text-xl font-bold text-white/70"
                    aria-hidden="true"
                  >
                    تخفیف
                  </span>
                </p>
              )}

              {tiles.length > 0 && (
                <ul className="grid w-full max-w-md grid-cols-3 gap-3">
                  {tiles.map((card, index) => (
                    <BannerTile key={card.id} card={card} index={index} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** A picked product's photo, tilted like a tag on a rack, with its percent. */
function BannerTile({ card, index }: { card: ProductCard; index: number }) {
  const { price, oldPrice } = cardPrice(card);
  const percent = discountPercent(price, oldPrice);
  const imageKey = card.images[0]?.objectKey;
  // Direction-neutral decoration: the middle tile stands straight.
  const tilt = ['-rotate-3', 'translate-y-2', 'rotate-3'][index] ?? '';
  return (
    <li
      className={cn('transition-transform duration-300 hover:rotate-0', tilt)}
    >
      <Link
        href={productPath(card.familyOpenSlug)}
        className="relative block aspect-square overflow-hidden rounded-2xl bg-white shadow-lg ring-4 ring-white/10"
        data-umami-event="home-campaign-product-click"
      >
        {imageKey && (
          <Image
            src={imageSrc(imageKey)}
            alt={card.title}
            fill
            sizes="(min-width: 1024px) 140px, 30vw"
            className="object-cover"
          />
        )}
        {percent !== null && (
          <span className="bg-accent-strong nums absolute end-1.5 top-1.5 rounded-full px-1.5 py-0.5 text-[0.7rem] font-bold text-white">
            {formatPercent(percent / 100)}
          </span>
        )}
      </Link>
    </li>
  );
}

/**
 * Decoration only (`aria-hidden`): a terracotta glow and a big outlined price
 * tag with a paw for its hole — the shop's own Black Friday mark. Physical
 * placement is fine here: nothing about it reads in a direction.
 */
function BannerDecoration() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-10"
    >
      <div className="bg-accent/20 absolute -top-24 -left-24 size-96 rounded-full blur-3xl" />
      <div className="bg-brand/10 absolute -right-20 -bottom-32 size-80 rounded-full blur-3xl" />
      <svg
        viewBox="0 0 200 200"
        className="absolute -bottom-10 left-6 hidden size-72 -rotate-12 text-white/[0.06] lg:block"
        fill="none"
        stroke="currentColor"
        strokeWidth="6"
        strokeLinejoin="round"
      >
        <path d="M20 40 L110 40 L180 100 L110 160 L20 160 Z" />
        <circle cx="60" cy="100" r="10" fill="currentColor" stroke="none" />
        <circle cx="45" cy="80" r="5" fill="currentColor" stroke="none" />
        <circle cx="60" cy="72" r="5" fill="currentColor" stroke="none" />
        <circle cx="75" cy="80" r="5" fill="currentColor" stroke="none" />
      </svg>
      <div
        className="absolute inset-0 opacity-[0.04]"
        style={{
          backgroundImage:
            'repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 14px)',
        }}
      />
    </div>
  );
}
