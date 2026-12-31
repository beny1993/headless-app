import Image from 'next/image';
import { ChevronDown } from 'lucide-react';
import type { ContentValue } from '@/lib/content/site-content';
import { imageSrc } from '@/lib/storage/image-url';
import { PATHS, shopPath } from '@/lib/constant/paths';
import { ContentLink } from '@/features/storefront/content-link';
import { resolveLink, type LinkTargets } from '@/lib/content/link';

/**
 * The home hero.
 *
 * The prototype's hero is `min-h-screen` under a transparent navbar; ours sits
 * below a solid one (see `navbar.tsx`), so it takes the viewport minus the
 * navbar's 4rem instead of overlapping it.
 *
 * Text sits on `--ink` with the photo at 50% opacity plus a gradient — that is
 * what makes white body copy and `--accent-on-dark` land at their measured
 * contrast ratios rather than floating over an unpredictable photograph.
 *
 * The editorial fields (eyebrow, headline, accent line, body, image, and the two
 * button labels) are admin content — rendered as plain text nodes; the headline's
 * own line breaks come from `whitespace-pre-line`, and the break before the accent
 * line stays a code `<br />`. Each button's destination is content too
 * (`shopCtaLink` / `aboutCtaLink`), falling back to the shop and /about when
 * unset; the badge stays in code.
 */
export function HeroSection({
  content,
  targets,
}: {
  content: ContentValue<'home.hero'>;
  targets: LinkTargets;
}) {
  return (
    <section className="bg-ink relative flex min-h-[calc(100vh-4rem)] items-center overflow-hidden">
      <div className="absolute inset-0">
        <Image
          src={imageSrc(content.image.key)}
          alt={content.image.alt}
          fill
          // The page's LCP element: it must not be lazy-loaded, and it is
          // always full-bleed.
          priority
          sizes="100vw"
          className="object-cover opacity-50"
        />
        <div className="from-ink/90 via-ink/50 absolute inset-0 bg-gradient-to-l to-transparent" />
      </div>

      {/* Decoration only — direction-neutral, so physical placement is fine. */}
      <div className="bg-accent/10 absolute top-1/2 left-0 h-[500px] w-[500px] -translate-y-1/2 rounded-full blur-3xl" />

      <div className="relative z-10 mx-auto w-full max-w-7xl px-4 py-16 sm:px-8 lg:px-12">
        <div className="max-w-2xl">
          <div className="mb-6 flex flex-wrap items-center gap-3">
            <span className="text-accent-on-dark text-sm font-medium tracking-widest">
              {content.eyebrow}
            </span>
            <span className="flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs text-white/80 backdrop-blur-sm">
              <span aria-hidden="true">🐱</span> گربه
              <span className="mx-1 text-white/40" aria-hidden="true">
                ·
              </span>
              <span aria-hidden="true">🐶</span> سگ
            </span>
          </div>

          <h1
            className="mb-6 font-semibold whitespace-pre-line text-white"
            style={{ fontSize: 'clamp(2.5rem, 6vw, 4.5rem)', lineHeight: 1.2 }}
          >
            {content.headline}
            <br />
            <span className="text-accent-on-dark">{content.accent}</span>
          </h1>

          <p className="mb-10 max-w-lg text-lg leading-relaxed whitespace-pre-line text-white/70">
            {content.body}
          </p>

          <div className="flex flex-wrap gap-4">
            <ContentLink
              {...resolveLink(content.shopCtaLink, shopPath(), targets)}
              className="bg-brand hover:bg-brand-hover text-brand-foreground rounded-xl px-8 py-4 font-bold transition-[transform,background-color] duration-200 hover:scale-105"
              data-umami-event="home-hero-shop-click"
            >
              {content.shopCta}
            </ContentLink>
            <ContentLink
              {...resolveLink(content.aboutCtaLink, PATHS.ABOUT, targets)}
              className="rounded-xl border border-white/20 bg-white/10 px-8 py-4 font-semibold text-white backdrop-blur-sm transition-colors duration-200 hover:bg-white/20"
              data-umami-event="home-hero-about-click"
            >
              {content.aboutCta}
            </ContentLink>
          </div>
        </div>
      </div>

      {/* Scroll hint. The global reduce-motion block stops the bounce. */}
      <div
        className="absolute bottom-8 left-1/2 -translate-x-1/2 animate-bounce text-white/60"
        aria-hidden="true"
      >
        <ChevronDown size={20} />
      </div>
    </section>
  );
}
