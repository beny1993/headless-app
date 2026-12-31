// The Black Friday campaign (`Story - Black Friday Campaign`), end to end: an
// admin puts two products on sale with their own prices and a window, the home
// banner leads a shopper to `/sale`, a discount code refuses a cart of sale
// items, the sale price is what checkout charges, the product form will not
// touch a price the campaign owns, and «پایان کمپین» puts every price back —
// banner gone, `/sale` landing on the shop.
//
// The products are this run's own `e2e-…` ones, made and deleted through the
// API, so the seeded catalog the other specs price against is never on sale.
// The campaign is the app's one campaign: the spec ends whatever was running
// first and ends its own at the end, leaving it switched off with no products.
import type { APIRequestContext } from '@playwright/test';
import { z } from 'zod';
import { PET_TYPES } from '@/db/schema/catalog';
import { SEED_CATEGORIES } from '@/db/seed/catalog-data';
import { SALE_PAGE_SIZE, dateToTehranLocal } from '@/lib/campaign/campaign';
import {
  DELETE_INTENTS,
  productDeleteSearch,
} from '@/lib/catalog/product-delete';
import {
  API_PATHS,
  PATHS,
  PROTECTED_PATHS,
  adminEditProductPath,
  apiAdminDiscountPath,
  apiAdminProductPath,
  productPath,
} from '@/lib/constant/paths';
import { DISCOUNT_TYPES } from '@/lib/discount/discount-code';
import {
  formatNumber,
  formatPercent,
  formatToman,
  toPersianDigits,
} from '@/lib/format';
import { DISCOUNT_SALE_ONLY } from '@/logic/checkout/discount';
import {
  ADMIN_STATE,
  apiCall,
  expect,
  expectFailedRequest,
  openCheckout,
  runId,
  test,
} from './support';

test.use({ storageState: ADMIN_STATE });

const idOf = z.object({ data: z.object({ id: z.uuid() }) });

async function makeProduct(
  request: APIRequestContext,
  { title, slug, price }: { title: string; slug: string; price: number },
) {
  const categories = z
    .object({ data: z.array(z.object({ id: z.uuid(), slug: z.string() })) })
    .parse(await (await request.get(API_PATHS.CATEGORIES)).json()).data;
  const category = categories.find(
    (candidate) => candidate.slug === SEED_CATEGORIES[0].slug,
  );
  if (!category) throw new Error('The seeded category is missing.');
  const created = await request.post(API_PATHS.ADMIN_PRODUCTS, {
    data: {
      title,
      slug,
      price,
      stock: 5,
      categoryId: category.id,
      petTypes: [PET_TYPES.CAT],
      isActive: true,
    },
  });
  expect(created.status(), `creating ${slug}`).toBe(201);
  return idOf.parse(await created.json()).data.id;
}

const endCampaign = (request: APIRequestContext) =>
  request.post(API_PATHS.ADMIN_CAMPAIGN_END);

test('an admin runs a sale a shopper reaches from the home banner, then ends it', async ({
  page,
  shopper,
}) => {
  const id = runId();
  const title = `بلک فرایدی ${id}`;
  const food = {
    title: `غذای حراج ${id}`,
    slug: `e2e-sale-food-${id}`,
    price: 200_000,
  };
  const toy = {
    title: `اسباب‌بازی حراج ${id}`,
    slug: `e2e-sale-toy-${id}`,
    price: 100_000,
  };
  const code = `E2E${id.toUpperCase()}`;

  // Whatever an earlier run or the dev database left running goes first.
  await endCampaign(page.request);
  const foodId = await makeProduct(page.request, food);
  const toyId = await makeProduct(page.request, toy);
  const createdCode = await page.request.post(API_PATHS.ADMIN_DISCOUNTS, {
    data: { code, type: DISCOUNT_TYPES.PERCENT, value: 10, isActive: true },
  });
  expect(createdCode.status(), 'creating the code').toBe(201);
  const codeId = idOf.parse(await createdCode.json()).data.id;

  try {
    // ── The admin sets it up ─────────────────────────────────────────────────
    await page.goto(PROTECTED_PATHS.CAMPAIGN);
    await page
      .locator('[data-umami-event="admin-panel-campaign-enabled"]')
      .check();
    await page
      .locator('[data-umami-event="admin-panel-campaign-starts"]')
      .fill(dateToTehranLocal(new Date(Date.now() - 60 * 60 * 1000)));
    await page
      .locator('[data-umami-event="admin-panel-campaign-ends"]')
      .fill(dateToTehranLocal(new Date(Date.now() + 24 * 60 * 60 * 1000)));
    await page
      .locator('[data-umami-event="admin-panel-campaign-title"]')
      .fill(title);
    await page
      .locator('[data-umami-event="admin-panel-campaign-badge"]')
      .fill('بلک فرایدی');
    const countdown = page.locator(
      '[data-umami-event="admin-panel-campaign-countdown"]',
    );
    // An earlier run may have left it off; this sale counts down.
    await countdown.check();

    const add = async (name: string, salePrice: string) => {
      await page
        .locator('[data-umami-event="admin-panel-campaign-search"]')
        .fill(id);
      await page
        .locator('[data-umami-event="admin-panel-campaign-add"]', {
          hasText: name,
        })
        .click();
      await page
        .locator('[data-campaign-item]', { hasText: name })
        .locator('[data-umami-event="admin-panel-campaign-sale-price"]')
        .fill(salePrice);
    };
    await add(food.title, '150000'); // 25%
    await add(toy.title, '۷۰٬۰۰۰'); // 30%, typed in Persian digits
    await expect(
      page.locator('[data-campaign-item]', { hasText: toy.title }),
    ).toContainText(`${formatPercent(0.3)} تخفیف`);

    const [saved] = await Promise.all([
      page.waitForResponse(apiCall('PUT', API_PATHS.ADMIN_CAMPAIGN)),
      page.locator('[data-umami-event="admin-panel-campaign-save"]').click(),
    ]);
    expect(saved.status(), 'saving the campaign').toBe(200);
    await expect(page.getByTestId('campaign-state')).toHaveText('فعال');

    // ── The shopper finds it ─────────────────────────────────────────────────
    await shopper.goto(PATHS.HOME);
    const banner = shopper.locator('[data-campaign-banner="home"]');
    await expect(banner.getByRole('heading', { name: title })).toBeVisible();
    // «تا ٪X»: the biggest discount among the picks, never typed.
    // Phones show it above the title, wider screens beside the copy: one of
    // the two is on screen at either width.
    await expect(
      banner
        .getByLabel(`تا ${formatPercent(0.3)} تخفیف`)
        .filter({ visible: true }),
    ).toHaveCount(1);
    // The live countdown to the end (a day out, so «۲۳ ساعت …»), and it ticks.
    const timer = banner.getByRole('timer');
    await expect(timer).toHaveAttribute(
      'aria-label',
      /^۲۳ ساعت.* تا پایان حراج$/,
    );
    const shown = await timer.textContent();
    await expect.poll(() => timer.textContent()).not.toBe(shown);
    await expect(banner.locator('[data-campaign-badge]')).toHaveText(
      'بلک فرایدی',
    );
    // The strip on top of the hero says the same figure, at either width.
    const strip = shopper.locator('[data-campaign-topbar]');
    await expect(strip).toBeVisible();
    await expect(strip.locator('[data-campaign-badge]')).toHaveText(
      'بلک فرایدی',
    );
    await expect(strip).toHaveAttribute('href', PATHS.SALE);
    await expect(strip).toContainText(`تا ${formatPercent(0.3)} تخفیف`);
    await banner
      .locator('[data-umami-event="home-campaign-cta-click"]')
      .click();
    await expect(shopper).toHaveURL(PATHS.SALE);
    // Read the head the way a crawler does, from a full load: right after the
    // client-side hop the home page's own robots tag can still sit beside it.
    await shopper.reload();
    await expect(shopper.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, follow',
    );

    const cards = shopper.locator('main article');
    await expect(cards).toHaveCount(2);
    // In the admin's order, each with its own percent and struck price.
    await expect(cards.nth(0)).toContainText(food.title);
    await expect(cards.nth(0)).toContainText(`${formatPercent(0.25)} تخفیف`);
    await expect(cards.nth(0)).toContainText(formatToman(200_000));
    await expect(cards.nth(1)).toContainText(toy.title);
    await expect(cards.nth(1)).toContainText(`${formatPercent(0.3)} تخفیف`);
    await expect(cards.nth(1)).toContainText(formatToman(70_000));
    // The sale page's head and every sale card count down to the same end.
    await expect(
      shopper.locator('[data-campaign-banner="page"]').getByRole('timer'),
    ).toBeVisible();
    for (const card of await cards.all()) {
      await expect(card.getByRole('timer')).toContainText('پایان حراج');
    }

    // ── A code does not stack on a sale; checkout charges the sale price ─────
    await openCheckout(shopper, productPath(toy.slug));
    expectFailedRequest(
      shopper,
      new RegExp(`^422 \\S+${API_PATHS.CHECKOUT_PREVIEW}$`),
    );
    await shopper
      .locator('[data-umami-event="checkout-discount-code"]')
      .fill(code);
    await shopper
      .locator('[data-umami-event="checkout-discount-apply"]')
      .click();
    await expect(shopper.locator('[id$="-discount-error"]')).toHaveText(
      DISCOUNT_SALE_ONLY,
    );
    await expect(shopper.getByRole('main')).toContainText(formatToman(70_000));

    // ── The campaign owns the price while it runs ────────────────────────────
    await page.goto(adminEditProductPath(toyId));
    await expect(page.getByLabel('قیمت (تومان)')).toHaveAttribute(
      'readonly',
      '',
    );
    await expect(page.getByLabel('قیمت (تومان)')).toHaveValue('70000');

    // ── «پایان کمپین» puts every price back ──────────────────────────────────
    await page.goto(PROTECTED_PATHS.CAMPAIGN);
    await page.locator('[data-umami-event="admin-panel-campaign-end"]').click();
    const [ended] = await Promise.all([
      page.waitForResponse(apiCall('POST', API_PATHS.ADMIN_CAMPAIGN_END)),
      page
        .locator('[data-umami-event="admin-panel-campaign-end-confirm"]')
        .click(),
    ]);
    expect(ended.status(), 'ending the campaign').toBe(200);
    await expect(page.getByTestId('campaign-state')).toHaveText('خاموش');
    await expect(page.locator('[data-campaign-item]')).toHaveCount(0);

    await shopper.goto(PATHS.HOME);
    await expect(shopper.locator('[data-campaign-banner]')).toHaveCount(0);
    await expect(shopper.locator('[data-campaign-topbar]')).toHaveCount(0);
    await shopper.goto(PATHS.SALE);
    await expect(shopper).toHaveURL(PATHS.SHOP);
    await shopper.goto(productPath(toy.slug));
    await expect(shopper.getByRole('main')).toContainText(formatToman(100_000));
    await expect(shopper.getByRole('main')).not.toContainText(
      `${formatPercent(0.3)} تخفیف`,
    );
  } finally {
    await endCampaign(page.request);
    await page.request.patch(apiAdminDiscountPath(codeId), {
      data: { isActive: false },
    });
    for (const productId of [foodId, toyId]) {
      await page.request.delete(
        `${apiAdminProductPath(productId)}${productDeleteSearch({ confirm: DELETE_INTENTS.DELETE })}`,
      );
    }
  }
});

test('a campaign takes any number of products, and /sale pages them', async ({
  page,
  shopper,
}) => {
  const id = runId();
  // One more than a page, so the last page holds exactly one card.
  const count = SALE_PAGE_SIZE + 1;
  await endCampaign(page.request);
  const productIds: string[] = [];
  try {
    for (let i = 0; i < count; i += 1) {
      productIds.push(
        await makeProduct(page.request, {
          title: `حراج بزرگ ${id} ${i}`,
          slug: `e2e-sale-many-${id}-${i}`,
          price: 100_000,
        }),
      );
    }
    const saved = await page.request.put(API_PATHS.ADMIN_CAMPAIGN, {
      data: {
        isEnabled: true,
        title: `حراج بزرگ ${id}`,
        subtitle: 'تخفیف ویژه',
        ctaLabel: 'دیدن تخفیف‌ها',
        badgeLabel: '',
        showCountdown: true,
        startsAt: dateToTehranLocal(new Date(Date.now() - 60 * 60 * 1000)),
        endsAt: dateToTehranLocal(new Date(Date.now() + 24 * 60 * 60 * 1000)),
        items: productIds.map((productId) => ({
          productId,
          salePrice: 50_000,
        })),
      },
    });
    expect(
      saved.status(),
      `saving more than a page of products: ${await saved.text()}`,
    ).toBe(200);

    // The admin sees them all, with no cap to fill.
    await page.goto(PROTECTED_PATHS.CAMPAIGN);
    await expect(page.locator('[data-campaign-item]')).toHaveCount(count);
    await expect(page.getByTestId('campaign-item-count')).toHaveText(
      `${toPersianDigits(count)} محصول`,
    );
    await expect(
      page.locator('[data-umami-event="admin-panel-campaign-search"]'),
    ).toBeEnabled();

    // The shopper gets a page of cards, a pager, and the rest on page two.
    await shopper.goto(PATHS.SALE);
    await expect(
      shopper.locator('[data-campaign-banner="page"]'),
    ).toContainText(`${toPersianDigits(count)} محصول با قیمت ویژه`);
    const cards = shopper.locator('main article');
    await expect(cards).toHaveCount(SALE_PAGE_SIZE);
    await expect(cards.first()).toContainText(`حراج بزرگ ${id} 0`);
    const pager = shopper.getByRole('navigation', {
      name: 'صفحه‌بندی محصولات حراج',
    });
    await pager.getByRole('link', { name: `صفحه ${formatNumber(2)}` }).click();
    await expect(shopper).toHaveURL(`${PATHS.SALE}?page=2`);
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText(
      `حراج بزرگ ${id} ${SALE_PAGE_SIZE}`,
    );
    await expect(cards.first().getByRole('timer')).toContainText('پایان حراج');
    // Past the end reads as the last page, never an empty one.
    await shopper.goto(`${PATHS.SALE}?page=99`);
    await expect(cards).toHaveCount(1);
  } finally {
    // The campaign first: its rows hold the products it priced.
    await endCampaign(page.request);
    for (const productId of productIds) {
      await page.request.delete(
        `${apiAdminProductPath(productId)}${productDeleteSearch({ confirm: DELETE_INTENTS.DELETE })}`,
      );
    }
  }
});

test('an always-on sale shows no badge, no end and no countdown', async ({
  page,
  shopper,
}) => {
  const id = runId();
  await endCampaign(page.request);
  let productId: string | undefined;
  try {
    productId = await makeProduct(page.request, {
      title: `حراج همیشگی ${id}`,
      slug: `e2e-sale-always-${id}`,
      price: 100_000,
    });
    const saved = await page.request.put(API_PATHS.ADMIN_CAMPAIGN, {
      data: {
        isEnabled: true,
        title: `تخفیف همیشگی ${id}`,
        subtitle: 'تخفیف ویژه',
        ctaLabel: 'دیدن تخفیف‌ها',
        badgeLabel: '',
        showCountdown: false,
        startsAt: '',
        endsAt: '',
        items: [{ productId, salePrice: 80_000 }],
      },
    });
    expect(saved.status(), `saving: ${await saved.text()}`).toBe(200);

    // The admin reads it as live, with both dates blank and the switch off.
    await page.goto(PROTECTED_PATHS.CAMPAIGN);
    await expect(page.getByTestId('campaign-state')).toHaveText('فعال');
    await expect(
      page.locator('[data-umami-event="admin-panel-campaign-starts"]'),
    ).toHaveValue('');
    await expect(
      page.locator('[data-umami-event="admin-panel-campaign-ends"]'),
    ).toHaveValue('');
    await expect(
      page.locator('[data-umami-event="admin-panel-campaign-countdown"]'),
    ).not.toBeChecked();

    // The shopper sees the sale, and nothing about an occasion or an end.
    await shopper.goto(PATHS.HOME);
    const banner = shopper.locator('[data-campaign-banner="home"]');
    await expect(
      banner.getByRole('heading', { name: `تخفیف همیشگی ${id}` }),
    ).toBeVisible();
    const strip = shopper.locator('[data-campaign-topbar]');
    await expect(strip).toContainText(`تا ${formatPercent(0.2)} تخفیف`);
    for (const area of [banner, strip]) {
      await expect(area.locator('[data-campaign-badge]')).toHaveCount(0);
      await expect(area.locator('[data-campaign-end]')).toHaveCount(0);
      await expect(area.getByRole('timer')).toHaveCount(0);
    }
    await shopper.goto(PATHS.SALE);
    const cards = shopper.locator('main article');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText(formatToman(80_000));
    await expect(shopper.getByRole('timer')).toHaveCount(0);
  } finally {
    await endCampaign(page.request);
    if (productId) {
      await page.request.delete(
        `${apiAdminProductPath(productId)}${productDeleteSearch({ confirm: DELETE_INTENTS.DELETE })}`,
      );
    }
  }
});
