import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Tag } from 'lucide-react';
import { Pagination } from '@/components/ui/pagination';
import { CampaignBanner } from '@/features/storefront/campaign/campaign-banner';
import { ProductCard } from '@/features/storefront/product/product-card';
import { SALE_PAGE_SIZE, shownEnd } from '@/lib/campaign/campaign';
import { PATHS } from '@/lib/constant/paths';
import { pageOf, pageParamSchema } from '@/lib/pagination';
import { absoluteUrl } from '@/lib/seo';
import { loadLiveCampaign } from '@/logic/storefront/campaign';

/**
 * The sale campaign's page: the products the admin picked, in their order,
 * sold-out families last. Live only inside the campaign's window; outside it
 * the URL sends the shopper to the shop with a temporary redirect, so a link
 * shared on Instagram after the sale still lands somewhere useful.
 *
 * `noindex, follow` and out of the sitemap: a week-long page of prices that
 * change. It still claims its own canonical.
 *
 * Rendered per request, with no `loading.tsx` above it: the redirect must be
 * decided before the first byte, or it would stream inside a 200.
 *
 * A campaign has no cap on its products, so the cards come
 * {@link SALE_PAGE_SIZE} to a page. An unreadable `?page=` reads as the first;
 * one past the end as the last (the shop shows an empty page there instead,
 * whose empty state names its filters; `/sale` has none). The order, sold-out
 * families last, is the whole campaign's, then paged; the banner counts all.
 */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'حراج',
  alternates: { canonical: absoluteUrl(PATHS.SALE) },
  robots: { index: false, follow: true },
};

const salePageHref = (page: number) =>
  page <= 1 ? PATHS.SALE : `${PATHS.SALE}?page=${page}`;

export default async function SalePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const now = new Date();
  const sale = await loadLiveCampaign(now);
  if (!sale) redirect(PATHS.SHOP);
  const { campaign, cards } = sale;
  // Each card counts down only when the storefront prints the end at all.
  const end = shownEnd(campaign);
  const shown = pageOf(
    cards,
    pageParamSchema.parse((await searchParams).page),
    SALE_PAGE_SIZE,
  );

  return (
    <main className="pb-20">
      <CampaignBanner
        campaign={campaign}
        cards={cards}
        variant="page"
        now={now.getTime()}
      />

      <div className="mx-auto max-w-7xl px-4 sm:px-8">
        {cards.length === 0 ? (
          <div className="bg-secondary/30 flex flex-col items-center rounded-3xl px-6 py-24 text-center">
            <Tag
              size={32}
              className="text-accent-strong mb-4"
              aria-hidden="true"
            />
            <h2 className="mb-2 text-xl font-bold">
              فعلاً محصولی در این کمپین نیست
            </h2>
            <p className="text-muted-foreground mb-6 text-sm">
              به‌زودی محصولات حراج اینجا می‌آیند. تا آن موقع سری به فروشگاه بزن.
            </p>
            <Link
              href={PATHS.SHOP}
              className="bg-brand hover:bg-brand-hover text-brand-foreground rounded-xl px-6 py-3 font-bold transition-colors"
              data-umami-event="sale-empty-shop-click"
            >
              رفتن به فروشگاه
            </Link>
          </div>
        ) : (
          <>
            <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {shown.items.map((card, index) => (
                <li key={card.id}>
                  <ProductCard
                    product={card}
                    eager={index < 4}
                    saleCountdown={
                      end
                        ? {
                            endsAt: end.toISOString(),
                            serverNow: now.getTime(),
                          }
                        : undefined
                    }
                  />
                </li>
              ))}
            </ul>
            <Pagination
              page={shown.page}
              totalPages={shown.totalPages}
              hrefFor={salePageHref}
              label="صفحه‌بندی محصولات حراج"
              event="sale-pagination"
              className="mt-10"
            />
          </>
        )}
      </div>
    </main>
  );
}
