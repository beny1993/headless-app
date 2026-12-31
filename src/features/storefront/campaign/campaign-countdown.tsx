'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import {
  countdownLabel,
  countdownParts,
  formatCountdown,
} from '@/lib/campaign/campaign';
import { toPersianDigits } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * The live time left until the campaign's end (Benyamin, 2026-11-23), on the
 * banners (`tiles`) and on each `/sale` card (`chip`).
 *
 * Hydration: the server renders the time left at its own `now`, which the page
 * passes down; the hydrating render must reproduce exactly that, so the
 * clock's server snapshot is "no client time yet" and the component falls back
 * to `serverNow`.
 *
 * After hydration it counts on from the SERVER's time: `serverNow` plus the
 * time the browser has seen pass since it got that value. The browser's own
 * date is never trusted, so a phone whose clock is hours off still shows the
 * real time left (and does not refresh a sale that is still on). Every
 * countdown on the page reads one shared clock, sampled four times a second
 * so the seconds digit never skips or repeats.
 *
 * At the end the countdown renders nothing, and the one instance asked to
 * (`refreshOnEnd`, the banner's) refreshes the page a second after the end, so
 * the server, which compares to the millisecond, already finds the campaign
 * over. A refresh that still came back live (a new `serverNow`) may try once
 * more. The end is exclusive, as everywhere.
 *
 * `role="timer"` is never announced on its own (its live region is off), so a
 * screen reader hears the time left when it reaches it, in words, and is not
 * read a new number every second. The digits are hidden from it.
 */
export function CampaignCountdown({
  endsAt,
  serverNow,
  variant,
  refreshOnEnd = false,
  className,
}: {
  /** The campaign's end, as an ISO string (a server prop crosses as text). */
  endsAt: string;
  /** The server's `Date.now()` when it rendered the page. */
  serverNow: number;
  variant: 'tiles' | 'chip';
  refreshOnEnd?: boolean;
  className?: string;
}) {
  const clientNow = useSyncExternalStore<number | null>(
    subscribe,
    readClock,
    noClientTime,
  );
  // When this `serverNow` reached the browser, by the browser's clock. Only
  // the time elapsed since then is read off that clock, never its date. Reset
  // during render when a refresh brings a new `serverNow` (React's pattern for
  // state derived from a changed prop).
  const [anchor, setAnchor] = useState(() => ({
    serverNow,
    seenAt: readClock(),
  }));
  if (anchor.serverNow !== serverNow) {
    setAnchor({ serverNow, seenAt: readClock() });
  }
  const now =
    clientNow === null ? serverNow : serverNow + (clientNow - anchor.seenAt);
  const endMs = Date.parse(endsAt);
  const parts = countdownParts(new Date(endMs), now);

  const router = useRouter();
  const refreshedFor = useRef<number | null>(null);
  // Only after hydration, and a second past the end: `countdownParts` floors,
  // so it reads «over» up to a second early, when the server would still
  // render the sale.
  const ended = clientNow !== null && now >= endMs + END_GRACE_MS;
  useEffect(() => {
    if (!refreshOnEnd || !ended || refreshedFor.current === serverNow) return;
    refreshedFor.current = serverNow;
    router.refresh();
  }, [ended, refreshOnEnd, router, serverNow]);

  if (!parts) return null;
  const label = countdownLabel(parts);

  if (variant === 'chip') {
    return (
      <span
        role="timer"
        aria-label={label}
        className={cn(
          'bg-ink/80 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.7rem] font-medium text-white backdrop-blur-sm',
          className,
        )}
        data-campaign-countdown="chip"
      >
        <span aria-hidden="true">پایان حراج</span>
        <span className="tabular-nums" aria-hidden="true">
          {formatCountdown(parts)}
        </span>
      </span>
    );
  }

  // No «۰۰ روز» tile on the last day, as the chip and the label drop it too.
  const units = [
    ...(parts.days > 0 ? [{ value: parts.days, unit: 'روز' }] : []),
    { value: parts.hours, unit: 'ساعت' },
    { value: parts.minutes, unit: 'دقیقه' },
    { value: parts.seconds, unit: 'ثانیه' },
  ];
  return (
    <div
      role="timer"
      aria-label={label}
      className={cn('flex items-center gap-2', className)}
      data-campaign-countdown="tiles"
    >
      {units.map(({ value, unit }) => (
        <span
          key={unit}
          className="flex min-w-14 flex-col items-center rounded-xl bg-white/10 px-2 py-1.5 ring-1 ring-white/10"
          aria-hidden="true"
        >
          <span className="text-xl leading-none font-black tabular-nums sm:text-2xl">
            {toPersianDigits(String(value).padStart(2, '0'))}
          </span>
          <span className="mt-1 text-[0.65rem] text-white/60">{unit}</span>
        </span>
      ))}
    </div>
  );
}

// ── One clock for the page ──────────────────────────────────────────────────
// A module-level store: every countdown subscribes to the same interval, which
// runs only while at least one is mounted. It samples four times a second, so
// whatever the phase of the server's `now`, each displayed second lasts 750 to
// 1,250 ms and none is skipped or shown twice. The snapshot is cached between
// ticks so `useSyncExternalStore` sees a stable value. All three functions at
// module scope: a fresh `subscribe` per render would resubscribe each time.

/** How often the shared clock samples the browser's time. */
const TICK_MS = 250;
/** How long after the end the banner refreshes the page. */
const END_GRACE_MS = 1_000;

const listeners = new Set<() => void>();
let current: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function tick() {
  current = Date.now();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (timer === null) timer = setInterval(tick, TICK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
      current = null;
    }
  };
}

function readClock(): number {
  current ??= Date.now();
  return current;
}

const noClientTime = (): number | null => null;
