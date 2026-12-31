// The sale page's own decisions: outside the campaign it sends the shopper to
// the shop (before rendering anything), and it is kept out of the index while
// still naming its canonical. What it lists is `campaignCards`' subject
// (`src/logic/admin/campaign.integration.test.ts`) and the E2E's.
import { describe, expect, it, vi } from 'vitest';
import { PATHS } from '@/lib/constant/paths';
import { absoluteUrl } from '@/lib/seo';

const mocks = vi.hoisted(() => ({ loadLiveCampaign: vi.fn() }));
vi.mock('@/logic/storefront/campaign', () => ({
  loadLiveCampaign: mocks.loadLiveCampaign,
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

const page = await import('./page');
const at = (search: Record<string, string> = {}) => ({
  searchParams: Promise.resolve(search),
});

describe('/sale', () => {
  it('sends the shopper to the shop when no campaign is live', async () => {
    mocks.loadLiveCampaign.mockResolvedValue(null);
    await expect(page.default(at())).rejects.toThrow(`REDIRECT:${PATHS.SHOP}`);
  });

  it('renders while a campaign is live', async () => {
    mocks.loadLiveCampaign.mockResolvedValue({
      campaign: {
        id: '00000000-0000-4000-8000-000000000001',
        isEnabled: true,
        title: 'بلک فرایدی',
        subtitle: 'تخفیف',
        ctaLabel: 'دیدن',
        startsAt: new Date('2026-11-26T20:30:00Z'),
        endsAt: new Date('2026-12-03T20:30:00Z'),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      cards: [],
    });
    await expect(page.default(at())).resolves.toBeTruthy();
    // An unreadable page reads as the first and one past the end as the
    // last, never a 500. Which cards a page holds: `pageOf`'s tests and the E2E.
    for (const value of ['abc', '-3', '1e20', '999']) {
      await expect(page.default(at({ page: value }))).resolves.toBeTruthy();
    }
  });

  it('is rendered per request: the window depends on the clock', () => {
    expect(page.dynamic).toBe('force-dynamic');
  });

  it('stays out of the index but names its canonical', () => {
    expect(page.metadata.robots).toEqual({ index: false, follow: true });
    expect(page.metadata.alternates?.canonical).toBe(absoluteUrl(PATHS.SALE));
  });
});
