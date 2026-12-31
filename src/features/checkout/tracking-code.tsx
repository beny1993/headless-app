import { ExternalLink, Truck } from 'lucide-react';
import { POST_TRACKING_URL } from '@/lib/orders/tracking';
import { cn } from '@/lib/utils';

/**
 * The post's tracking code for a shipped order, on the shopper's order page.
 *
 * The code stays in ASCII, left to right, exactly as stored: the shopper
 * copies it into the post's tracking site, which reads it that way, so it is
 * never Persian-digit folded (the same rule as the gateway's ref id).
 * `select-all` makes one tap select the whole code on a phone.
 */
export function TrackingCode({
  code,
  className,
}: {
  code: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'bg-accent-soft border-accent/30 mb-5 flex items-start gap-3 rounded-2xl border p-4',
        className,
      )}
    >
      <Truck
        size={18}
        className="text-accent-hover mt-0.5 shrink-0"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">کد رهگیری پست</p>
        <p
          dir="ltr"
          className="mt-1 font-mono text-base font-bold tracking-wide break-all select-all"
        >
          {code}
        </p>
        <a
          href={POST_TRACKING_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent-hover mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline"
          data-umami-event="account-order-tracking-open"
        >
          رهگیری مرسوله در سایت پست
          <ExternalLink size={14} aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}
