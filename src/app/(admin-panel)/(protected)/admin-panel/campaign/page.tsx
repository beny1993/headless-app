import { requireAdmin } from '@/lib/auth/session';
import type { Metadata } from 'next';
import { ProductDao } from '@/db/dao/ProductDao';
import {
  CampaignEditor,
  type CampaignEditorValues,
} from '@/features/admin-panel/campaign/campaign-editor';
import { CAMPAIGN_DEFAULTS, dateToTehranLocal } from '@/lib/campaign/campaign';
import { displayTitle } from '@/lib/catalog/variant';
import { getAdminCampaign } from '@/logic/admin/campaign';

export const metadata: Metadata = { title: 'کمپین حراج' };

// Prices and the campaign's state move with every save and with the clock.
export const dynamic = 'force-dynamic';

export default async function AdminCampaignPage() {
  await requireAdmin();
  const [{ campaign, items }, products] = await Promise.all([
    getAdminCampaign(),
    // ponytail: listForAdmin also loads images the picker never shows; a slim
    // listing when the catalog grows (the content editor's picker does the same).
    ProductDao.listForAdmin({ active: true }),
  ]);

  const regularPrices = new Map(
    items.map((item) => [item.productId, item.regularPrice]),
  );
  const initial: CampaignEditorValues = campaign
    ? {
        isEnabled: campaign.isEnabled,
        title: campaign.title,
        subtitle: campaign.subtitle,
        ctaLabel: campaign.ctaLabel,
        badgeLabel: campaign.badgeLabel,
        showCountdown: campaign.showCountdown,
        startsAt: campaign.startsAt ? dateToTehranLocal(campaign.startsAt) : '',
        endsAt: campaign.endsAt ? dateToTehranLocal(campaign.endsAt) : '',
        items: items.map((item) => ({
          productId: item.productId,
          title: item.title,
          regularPrice: item.regularPrice,
          salePrice: String(item.salePrice),
          isActive: item.isActive,
          stock: item.stock,
          saved: true,
        })),
      }
    : { isEnabled: false, ...CAMPAIGN_DEFAULTS, items: [] };

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <div>
        <h1 className="text-2xl font-black">کمپین حراج</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          بنر صفحهٔ اصلی و صفحهٔ «حراج» فقط بین زمان شروع و پایان دیده می‌شوند.
          قیمت‌های حراج اما از لحظهٔ ذخیره روی سایت می‌نشینند و با «پایان کمپین»
          برمی‌گردند.
        </p>
      </div>
      <CampaignEditor
        key={campaign?.updatedAt.toISOString() ?? 'new'}
        initial={initial}
        hasCampaign={campaign !== null}
        now={new Date().toISOString()}
        options={products.map((product) => ({
          id: product.id,
          title: displayTitle(product),
          sku: product.sku,
          // A product already on the campaign is at its sale price now; a row
          // removed and added back before the save must still read its
          // snapshot as the regular price, as the server will.
          price: regularPrices.get(product.id) ?? product.price,
          stock: product.stock,
        }))}
      />
    </div>
  );
}
