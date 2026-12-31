// Request-level tests for the admin campaign API, driven through the real Hono
// `app` — so what they prove is the mount order in ../index.ts: the guard runs
// before both handlers, and both paths (the bare save and the end sub-path)
// drop the storefront's product cache. Only the session lookup and the cache's
// invalidation are mocked.
//
// No request here commits a campaign: the refused saves roll back, so this
// file cannot disturb the campaign `src/logic/admin/campaign.integration.test.ts`
// runs on in parallel. A successful save is that suite's subject, and the E2E's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { databaseReachable, importWithDb } from '@/db/test-db';
import { CACHE_TAGS } from '@/lib/cache/store';
import { API_PATHS } from '@/lib/constant/paths';
import type { ApiResponse } from '@/lib/hono/envelope';
import { CAMPAIGN_PRODUCT_UNAVAILABLE } from '@/logic/admin/campaign';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  invalidateTags: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ isAuthenticatedUser: mocks.getSession }));
vi.mock('@/lib/cache/store', async (original) => ({
  ...(await original<typeof import('@/lib/cache/store')>()),
  invalidateTags: mocks.invalidateTags,
}));

const { app } = await importWithDb(() => import('@/lib/hono'));

const asAdmin = () =>
  mocks.getSession.mockResolvedValue({
    user: { id: 'admin-1', email: 'a@example.com', role: 'admin' },
    session: { id: 's1' },
  });
const asCustomer = () =>
  mocks.getSession.mockResolvedValue({
    user: { id: 'cust-1', email: 'c@example.com', role: 'customer' },
    session: { id: 's2' },
  });
const anon = () => mocks.getSession.mockResolvedValue(null);

const body = (over: Record<string, unknown> = {}) => ({
  isEnabled: true,
  title: 'بلک فرایدی',
  subtitle: 'تخفیف ویژه',
  ctaLabel: 'دیدن',
  badgeLabel: 'بلک فرایدی',
  showCountdown: true,
  startsAt: '2026-11-27T00:00',
  endsAt: '2026-12-04T00:00',
  // A product that does not exist: the save is refused and rolls back.
  items: [
    { productId: '00000000-0000-4000-8000-0000000dead1', salePrice: 1_000 },
  ],
  ...over,
});

const send = (method: string, path: string, b?: unknown) =>
  app.request(path, {
    method,
    ...(b === undefined
      ? {}
      : {
          body: JSON.stringify(b),
          headers: { 'content-type': 'application/json' },
        }),
  });

const parse = async (res: Response) => ({
  status: res.status,
  body: (await res.json()) as ApiResponse<unknown>,
});

describe.skipIf(!databaseReachable)('admin campaign API', () => {
  afterEach(() => mocks.getSession.mockReset());

  describe('authorization', () => {
    it.each([
      ['PUT', API_PATHS.ADMIN_CAMPAIGN],
      ['POST', API_PATHS.ADMIN_CAMPAIGN_END],
    ])('%s %s answers 401 without a session', async (method, path) => {
      anon();
      const res = await send(method, path, body());
      expect(res.status).toBe(401);
      expect(mocks.invalidateTags).not.toHaveBeenCalled();
    });

    it.each([
      ['PUT', API_PATHS.ADMIN_CAMPAIGN],
      ['POST', API_PATHS.ADMIN_CAMPAIGN_END],
    ])('%s %s answers 403 to a customer', async (method, path) => {
      asCustomer();
      const res = await send(method, path, body());
      expect(res.status).toBe(403);
      expect(mocks.invalidateTags).not.toHaveBeenCalled();
    });
  });

  describe('save', () => {
    it('answers 400 with the Persian field error for a body zod refuses', async () => {
      asAdmin();
      const { status, body: answer } = await parse(
        await send(
          'PUT',
          API_PATHS.ADMIN_CAMPAIGN,
          body({ endsAt: '2026-11-26T00:00' }),
        ),
      );
      expect(status).toBe(400);
      expect(answer.status).toBe('error');
    });

    it('answers 400 naming the row a product refusal belongs to', async () => {
      asAdmin();
      const { status, body: answer } = await parse(
        await send('PUT', API_PATHS.ADMIN_CAMPAIGN, body()),
      );
      expect(status).toBe(400);
      expect(answer).toMatchObject({
        status: 'error',
        errors: [`items.0.productId: ${CAMPAIGN_PRODUCT_UNAVAILABLE}`],
      });
    });

    it('drops the product cache on the bare save path', async () => {
      asAdmin();
      await send('PUT', API_PATHS.ADMIN_CAMPAIGN, body());
      expect(mocks.invalidateTags).toHaveBeenCalledWith(CACHE_TAGS.PRODUCTS);
    });
  });

  describe('sub-paths', () => {
    it('drops the product cache under the campaign sub-paths', async () => {
      asAdmin();
      // A sub-path with no handler: the `/admin/campaign/*` mount still runs.
      // Not the real end, which would end whatever campaign this database
      // has — including the one the logic suite is using right now.
      await send('POST', `${API_PATHS.ADMIN_CAMPAIGN}/no-such-action`);
      expect(mocks.invalidateTags).toHaveBeenCalledWith(CACHE_TAGS.PRODUCTS);
    });
  });
});
