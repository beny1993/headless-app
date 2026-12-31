import { z } from 'zod';
import { SEED_CATEGORIES } from '@/db/seed/catalog-data';
import {
  DELETE_INTENTS,
  productDeleteSearch,
} from '@/lib/catalog/product-delete';
import {
  API_PATHS,
  PROTECTED_PATHS,
  adminNewProductPath,
  apiAdminProductPath,
  productPath,
  shopPath,
} from '@/lib/constant/paths';
import { ADMIN_STATE, expect, runId, test } from './support';

test.use({ storageState: ADMIN_STATE });

const CATEGORY = SEED_CATEGORIES[0];

// A product is found and named by the other spellings an admin gives it: the
// shop's search box matches them, the page prints them under its heading, and
// its `Product` structured data names them as `alternateName` for Google.
// The product is deleted at the end, so it runs at both widths.
test('a product is found by another name an admin gives it, and its page names them', async ({
  page,
}) => {
  const id = runId();
  const title = `خمیر آزمایشی ${id}`;
  const slug = `e2e-alt-${id}`;
  // A spelling the title never uses, unique to this run so the search can
  // match nothing else.
  const latinName = `Zylofen${id}`;
  const persianName = 'زیلوفن';

  await page.goto(adminNewProductPath());
  await page.getByLabel('عنوان محصول', { exact: true }).fill(title);
  await page.getByLabel('نشانی یکتا (slug)', { exact: true }).fill(slug);
  // The labels carry a ZWNJ; matching around it avoids typing one.
  await page.getByLabel(/^دسته/).selectOption({ label: CATEGORY.title });
  await page.getByLabel('قیمت (تومان)', { exact: true }).fill('99000');
  await page.getByLabel('موجودی', { exact: true }).fill('5');
  await page
    .locator('[data-umami-event="admin-panel-product-pet-cat"]')
    .click();
  // Typed the way an admin would: both commas, a repeat, stray spaces.
  await page
    .getByLabel(/^نام.های دیگر$/)
    .fill(` ${persianName} ,${latinName}، ${persianName} `);

  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === API_PATHS.ADMIN_PRODUCTS,
    ),
    page.locator('[data-umami-event="admin-panel-product-save"]').click(),
  ]);
  const { data } = z
    .object({
      data: z.object({ id: z.string().min(1), alternateNames: z.string() }),
    })
    .parse(await created.json());

  try {
    // Stored as one canonical line, the repeat dropped.
    expect(data.alternateNames).toBe(`${persianName}، ${latinName}`);
    await expect(page).toHaveURL(
      (url) => url.pathname === PROTECTED_PATHS.PRODUCTS,
    );

    // The shopper types the other name into the shop's search box — lower
    // case, as people type — and the product is the one result.
    await page.goto(shopPath());
    await page
      .locator('[data-umami-event="shop-search-type"]:visible')
      .fill(latinName.toLowerCase());
    await expect(page).toHaveURL((url) => url.searchParams.has('q'));
    const cards = page.locator('[data-umami-event="product-card-open"]');
    await expect(cards.filter({ hasText: title })).toHaveCount(1);
    await expect(cards).toHaveCount(1);

    await cards.click();
    await expect(page).toHaveURL((url) => url.pathname === productPath(slug));
    await expect(
      page.getByRole('heading', { level: 1, name: title }),
    ).toBeVisible();
    await expect(
      page.getByText(`${persianName}، ${latinName}`, { exact: false }),
    ).toBeVisible();

    // In the HTML the server sends, where a crawler reads it.
    const html = await (await page.request.get(productPath(slug))).text();
    const product = [
      ...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g),
    ]
      .map((match) => JSON.parse(match[1]) as Record<string, unknown>)
      .find((entity) => entity['@type'] === 'Product');
    expect(product?.alternateName).toEqual([persianName, latinName]);
  } finally {
    await page.request.delete(
      `${apiAdminProductPath(data.id)}${productDeleteSearch({ confirm: DELETE_INTENTS.DELETE })}`,
    );
  }
});
