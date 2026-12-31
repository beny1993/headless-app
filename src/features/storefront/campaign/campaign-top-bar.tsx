import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import type { Campaign } from '@/db/schema/campaigns';
import type { ProductCard } from '@/db/schema/catalog';
import {
  bestDiscountPercent,
  campaignEndLabel,
  shownEnd,
} from '@/lib/campaign/campaign';
import { PATHS } from '@/lib/constant/paths';
import { formatPercent } from '@/lib/format';
import { cardPrice } from '@/features/storefront/product/card-price';

/**
 * The live sale's strip on top of the home hero: one tap to `/sale`, on every
 * width. Terracotta fill with white text (`--accent-strong`, 4.98:1). Same
 * «تا ٪X» rule as the banner: the best percent a `/sale` card prints. The end
 * date and the subtitle drop out on a phone, where the strip stays one line.
 * The badge and the end are the admin's to switch off (an always-on discount
 * has neither): each prints only when set.
 */
export function CampaignTopBar({
  campaign,
  cards,
}: {
  campaign: Campaign;
  cards: ProductCard[];
}) {
  const end = shownEnd(campaign);
  const best = bestDiscountPercent(
    cards.filter((card) => card.familyInStock).map(cardPrice),
  );
  return (
    <Link
      href={PATHS.SALE}
      className="group bg-accent-strong hover:bg-accent-hover block text-white transition-colors"
      data-umami-event="home-topbar-campaign-click"
      data-campaign-topbar
    >
      <span className="mx-auto flex max-w-7xl items-center justify-center gap-x-3 px-4 py-2.5 text-sm sm:px-8 lg:px-12">
        {campaign.badgeLabel && (
          <span
            className="bg-ink rounded-full px-2.5 py-0.5 text-xs font-bold"
            data-campaign-badge
          >
            {campaign.badgeLabel}
          </span>
        )}
        <span className="font-bold">
          {best !== null
            ? `تا ${formatPercent(best / 100)} تخفیف`
            : campaign.title}
        </span>
        <span className="hidden text-white/85 md:inline">
          {campaign.subtitle}
        </span>
        {end && (
          <>
            <span className="hidden text-white/70 sm:inline" aria-hidden="true">
              ·
            </span>
            <span className="hidden text-white/85 sm:inline" data-campaign-end>
              {campaignEndLabel(end)}
            </span>
          </>
        )}
        <span className="ms-auto inline-flex items-center gap-1 font-bold underline-offset-4 group-hover:underline sm:ms-2">
          <span className="hidden sm:inline">{campaign.ctaLabel}</span>
          <ArrowLeft
            size={16}
            aria-hidden="true"
            className="transition-transform group-hover:-translate-x-1"
          />
        </span>
      </span>
    </Link>
  );
}
