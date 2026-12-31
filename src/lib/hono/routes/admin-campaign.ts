// Admin sale campaign — save it (optional window, copy, badge, countdown
// switch, products with sale prices) and end it (every price back). Mounted
// under `/admin/*` behind `requireAdmin` in ../index.ts, so nothing below
// re-checks authorization; both writes drop the storefront's product cache
// there too, since they move prices.
//
// No GET: the admin page reads `getAdminCampaign` server-side. The body is the
// shared client-safe `@/lib/campaign/campaign` schema. `z` from `zod` (see
// ../envelope.ts).
import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { Env } from 'hono';
import { z } from 'zod';
import { campaignInputSchema } from '@/lib/campaign/campaign';
import {
  CampaignInputError,
  endCampaign,
  saveCampaign,
} from '@/logic/admin/campaign';
import { pgErrorOf } from '@/db/pg-error';
import type { Campaign } from '@/db/schema/campaigns';
import { apiError, apiSuccess, apiSuccessSchema } from '../envelope';
import { errorResponse } from '../route-responses';
import type { AuthedEnv } from '../middleware/auth';

const NO_CAMPAIGN_MESSAGE = 'هنوز کمپینی ساخته نشده است.';
/** Two first saves at once: the unique product refused the second. */
const SAVE_CONFLICT_MESSAGE =
  'کمپین همزمان جای دیگری ذخیره شد؛ صفحه را تازه کن و دوباره ذخیره کن.';

const CampaignSchema = z
  .object({
    id: z.uuid(),
    isEnabled: z.boolean(),
    title: z.string(),
    subtitle: z.string(),
    ctaLabel: z.string(),
    badgeLabel: z.string(),
    showCountdown: z.boolean(),
    startsAt: z.iso.datetime().nullable(),
    endsAt: z.iso.datetime().nullable(),
  })
  .openapi('Campaign');

const toView = (campaign: Campaign) => ({
  id: campaign.id,
  isEnabled: campaign.isEnabled,
  title: campaign.title,
  subtitle: campaign.subtitle,
  ctaLabel: campaign.ctaLabel,
  badgeLabel: campaign.badgeLabel,
  showCountdown: campaign.showCountdown,
  startsAt: campaign.startsAt?.toISOString() ?? null,
  endsAt: campaign.endsAt?.toISOString() ?? null,
});

// ── Save ──────────────────────────────────────────────────────────────────────

export const campaignSaveRoute = createRoute({
  method: 'put',
  path: '/admin/campaign',
  tags: ['admin'],
  summary: 'Save the sale campaign and apply its prices (admin only)',
  request: {
    body: {
      content: { 'application/json': { schema: campaignInputSchema } },
      required: true,
    },
  },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: apiSuccessSchema(CampaignSchema, 'CampaignSaved'),
        },
      },
      description: 'The saved campaign',
    },
    400: errorResponse(
      'Invalid body, a missing product, or a sale price not below the regular price',
    ),
    401: errorResponse('No session'),
    403: errorResponse('Signed in, but not an admin'),
    409: errorResponse('Another save created the campaign at the same time'),
  },
});

export const campaignSaveHandler: RouteHandler<
  typeof campaignSaveRoute,
  Env & AuthedEnv
> = async (c) => {
  try {
    const saved = await saveCampaign(c.req.valid('json'));
    return c.json(apiSuccess(toView(saved)), 200);
  } catch (error) {
    if (error instanceof CampaignInputError) {
      return c.json(apiError(error.message, error.errors), 400);
    }
    const pg = pgErrorOf(error);
    if (
      pg?.code === '23505' &&
      pg.constraint === 'campaign_products_product_unique'
    ) {
      return c.json(apiError(SAVE_CONFLICT_MESSAGE), 409);
    }
    throw error;
  }
};

// ── End ───────────────────────────────────────────────────────────────────────

export const campaignEndRoute = createRoute({
  method: 'post',
  path: '/admin/campaign/end',
  tags: ['admin'],
  summary: 'End the campaign and restore every price (admin only)',
  responses: {
    200: {
      content: {
        'application/json': {
          schema: apiSuccessSchema(CampaignSchema, 'CampaignEnded'),
        },
      },
      description: 'The campaign, switched off with no products',
    },
    401: errorResponse('No session'),
    403: errorResponse('Signed in, but not an admin'),
    404: errorResponse('No campaign yet'),
  },
});

export const campaignEndHandler: RouteHandler<
  typeof campaignEndRoute,
  Env & AuthedEnv
> = async (c) => {
  const ended = await endCampaign();
  if (!ended) return c.json(apiError(NO_CAMPAIGN_MESSAGE), 404);
  return c.json(apiSuccess(toView(ended)), 200);
};
