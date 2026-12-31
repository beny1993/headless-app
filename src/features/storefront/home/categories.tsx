import Image from 'next/image';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { homeTiles } from '@/lib/catalog/category-tree';
import type { ContentValue } from '@/lib/content/site-content';
import { shopPath } from '@/lib/constant/paths';
import { imageSrc } from '@/lib/storage/image-url';
import { cn } from '@/lib/utils';
import { ContentLink } from '@/features/storefront/content-link';
import { resolveLink, type LinkTargets } from '@/lib/content/link';

export type CategoryTile = {
  id: string;
  title: string;
  slug: string;
  /** `categories.image_key` — the tile's photo, or `null` for a plain tile. */
  imageKey: string | null;
};

/**
 * The category strip. The section heading and the «همه دسته‌بندی‌ها» label are
 * admin content (`home.categories`), and so is where that label goes (unset: the
 * bare shop) and which categories come first (`categoryIds`); the tiles
 * themselves are catalog rows — title, slug and photo, all set in the admin
 * panel. `categories` is every main category in display order, and `homeTiles`
 * takes six of them: the picked ones, then the rest by display order, since the
 * mosaic is built for exactly that many and the others are one «همه
 * دسته‌بندی‌ها» click away. One with no photo falls back to a plain surface
 * rather than a broken image.
 *
 * Real `<Link>`s, not clickable `<div>`s (design review) — keyboard-reachable,
 * cmd-clickable, and crawlable.
 */
export function CategoriesSection({
  content,
  categories,
  targets,
}: {
  content: ContentValue<'home.categories'>;
  categories: CategoryTile[];
  targets: LinkTargets;
}) {
  if (categories.length === 0) return null;

  return (
    <section className="py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-8">
        <div className="mb-12 flex items-end justify-between gap-4">
          <ContentLink
            {...resolveLink(content.ctaLink, shopPath(), targets)}
            className="text-accent-strong flex items-center gap-1 text-sm font-medium hover:underline"
            data-umami-event="home-categories-all-click"
          >
            {/* In RTL the "forward" chevron points left. */}
            <ChevronLeft size={14} aria-hidden="true" />
            {content.cta}
          </ContentLink>
          <h2 className="text-4xl font-semibold">{content.headline}</h2>
        </div>

        {/* Rows are a fixed 10rem, never sized by the tiles: at three columns
            the middle row holds only tall tiles, and with nothing short in it
            to size it, it collapses and the tall tiles come out one row high. */}
        <div className="grid auto-rows-[10rem] grid-cols-2 gap-4 md:grid-cols-3">
          {homeTiles(categories, content.categoryIds).map((category, index) => {
            const image = category.imageKey && imageSrc(category.imageKey);

            return (
              <Link
                key={category.slug}
                href={shopPath({ category: category.slug })}
                className={cn(
                  'group bg-secondary relative block overflow-hidden rounded-2xl',
                  // The first and fourth tiles run tall, as in the design's
                  // mosaic: that fills two columns' eight cells exactly, but
                  // leaves the ninth of three columns empty, so the fifth
                  // runs tall there too.
                  (index === 0 || index === 3) && 'row-span-2',
                  index === 4 && 'md:row-span-2',
                )}
                data-umami-event="home-category-click"
              >
                {image && (
                  <Image
                    src={image}
                    alt=""
                    fill
                    sizes="(min-width: 768px) 33vw, 50vw"
                    className="object-cover transition-transform duration-500 group-hover:scale-105"
                  />
                )}
                {/* Dark only in a band behind the title, so the photo keeps
                    its colour: a product shot on white went grey under the
                    design's full-tile veil. A fixed band, so a tall tile
                    darkens no more of its photo than a short one. */}
                <div className="absolute inset-x-0 bottom-0 h-28 bg-linear-to-t from-black/70 via-black/40 to-transparent" />
                <h3 className="absolute end-4 bottom-4 text-xl font-semibold text-white">
                  {category.title}
                </h3>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}
