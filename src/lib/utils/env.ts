import { z } from 'zod';

export enum VARS {
  APP_CONFIG_DATABASE_URL = 'APP_CONFIG_DATABASE_URL',

  APP_CONFIG_AUTH_SECRET = 'APP_CONFIG_AUTH_SECRET',

  // Which SMS driver `src/lib/sms` dispatches through. `console` (the default)
  // writes codes to the server log instead of sending them — the mock the
  // project ships with, so a fresh clone logs in with no provider account.
  // `smsir` is the real provider; it needs the two variables below.
  APP_CONFIG_SMS_PROVIDER = 'APP_CONFIG_SMS_PROVIDER',
  // SMS.ir web-service key (`x-api-key`) and the id of the panel template the
  // code is substituted into. Both are read only when the provider is `smsir`,
  // and both are required then — a missing one throws at construction rather
  // than letting every login report success while sending nothing. The template
  // body must contain `#OTP#`.
  APP_CONFIG_SMSIR_API_KEY = 'APP_CONFIG_SMSIR_API_KEY',
  APP_CONFIG_SMSIR_TEMPLATE_ID = 'APP_CONFIG_SMSIR_TEMPLATE_ID',
  // The id of the SECOND panel template: the new-order alert sent to admins
  // (`src/logic/orders/notify-new-order.ts`). Its body must contain `#ORDER#`,
  // `#AMOUNT#` and `#METHOD#`. Read only when the provider is `smsir`, and only
  // on the order-alert path — deliberately NOT at driver construction, so a
  // production that flips to `smsir` before this template exists keeps signing
  // people in; only the alert fails, loudly.
  APP_CONFIG_SMSIR_ORDER_TEMPLATE_ID = 'APP_CONFIG_SMSIR_ORDER_TEMPLATE_ID',
  // The shopper's two order SMS (`src/logic/orders/notify-customer.ts`), each
  // its own panel template. CONFIRMED goes out only when the admin accepts the
  // order («تأیید پرداخت» on a card-to-card order, a waiting one accepted by
  // hand, or a Zarinpal order moved `paid → processing`) — never at a receipt
  // upload or a gateway verify — and its body must contain `#ORDER#`. SHIPPED goes out when
  // a post order is handed to the post and must contain `#ORDER#` and
  // `#TRACKING#`. Read only when the provider is `smsir`; while one is unset
  // that SMS is skipped (one warning per process), nothing else changes.
  APP_CONFIG_SMSIR_ORDER_CONFIRMED_TEMPLATE_ID = 'APP_CONFIG_SMSIR_ORDER_CONFIRMED_TEMPLATE_ID',
  APP_CONFIG_SMSIR_ORDER_SHIPPED_TEMPLATE_ID = 'APP_CONFIG_SMSIR_ORDER_SHIPPED_TEMPLATE_ID',
  // `true` echoes the one-time code back in the send-otp response, so the login
  // form can show it on screen. For staging/QA deployments, where the console
  // SMS driver means the code only ever reaches the server log. Anything but
  // `true` is off, and it does nothing unless the SMS provider is `console`
  // (see `src/lib/auth/otp-echo.ts`) — on its own it is a full auth bypass.
  APP_CONFIG_SHOW_OTP_IN_UI = 'APP_CONFIG_SHOW_OTP_IN_UI',

  // `true` closes the storefront: every public page shows the maintenance
  // screen, except to a signed-in admin, who sees the real site. `/login` and
  // the admin panel stay open so admins can sign in and stock the shop. Runtime,
  // so flipping it is an env change plus a restart, never a rebuild. Anything
  // but `true` is off. See `src/app/(app)/(store)/layout.tsx`.
  APP_CONFIG_MAINTENANCE_MODE = 'APP_CONFIG_MAINTENANCE_MODE',

  // Which Zarinpal driver `src/lib/zarinpal` dispatches through. `mock` (the
  // default) simulates the whole request/redirect/callback/verify flow locally
  // with no gateway account — the shipped default. The real `zarinpal` v4 HTTP
  // driver is present but inert until this names it AND the merchant id is set.
  APP_CONFIG_ZARINPAL_PROVIDER = 'APP_CONFIG_ZARINPAL_PROVIDER',
  // Zarinpal merchant id — required only when the provider is `zarinpal`.
  APP_CONFIG_ZARINPAL_MERCHANT_ID = 'APP_CONFIG_ZARINPAL_MERCHANT_ID',
  // `true` routes the real driver at Zarinpal's sandbox host instead of live.
  APP_CONFIG_ZARINPAL_SANDBOX = 'APP_CONFIG_ZARINPAL_SANDBOX',
  // `true` offers online payment at checkout; anything else (the default) shows
  // the Zarinpal option disabled and preselects card to card. Runtime, no rebuild.
  APP_CONFIG_ZARINPAL_ENABLED = 'APP_CONFIG_ZARINPAL_ENABLED',
  // `true` declares that this production build is MEANT to run on the simulated
  // gateway — a staging deploy, which is a production build with no gateway
  // account. Without it, `mock` in a production build refuses to serve at all
  // (`assertMockGatewayAllowed`), because the alternative is a shopper clicking
  // «پرداخت موفق» and the order settling `paid` for zero Toman. Runtime, never
  // NEXT_PUBLIC_: nothing in the browser may decide this.
  APP_CONFIG_ZARINPAL_ALLOW_MOCK = 'APP_CONFIG_ZARINPAL_ALLOW_MOCK',

  // `true` declares that this deploy sits behind the CDN (ArvanCloud since
  // 2026-10-06), so `X-Real-IP` may be trusted as the client address. Default
  // OFF, and deliberately so: the header is attacker-supplied on any origin
  // reachable directly, and a forged value per request mints a fresh rate-limit
  // bucket every time — which would make both the OTP limiter and the `/api/*`
  // limiter no protection at all. Off, both fall back to `x-forwarded-for`,
  // which Traefik overwrites. Turn this on only once 443 refuses non-CDN traffic
  // AND Traefik's `forwardedHeaders.trustedIPs` lists exactly the CDN's ranges
  // (docs/DEPLOY.md §6) — Traefik is what keeps the CDN's X-Real-IP and replaces
  // anyone else's. Fail safe, never fail open.
  APP_CONFIG_TRUST_REAL_IP_HEADER = 'APP_CONFIG_TRUST_REAL_IP_HEADER',

  // Which storage driver `src/lib/storage` dispatches through for product image
  // uploads. `local` (the default) writes files under APP_CONFIG_STORAGE_LOCAL_ROOT
  // and serves them from `/uploads/*` — the shipped default so uploads work on
  // local and test deployments with no object-storage account. The S3-compatible
  // (Arvan/Liara) driver is added when a provider is picked; until then selecting
  // it throws, like the real Zarinpal driver.
  APP_CONFIG_STORAGE_PROVIDER = 'APP_CONFIG_STORAGE_PROVIDER',
  // Filesystem root the `local` driver writes uploads into (and the serving route
  // reads them back from). Relative paths resolve from the process working
  // directory. Defaults to `uploads` at the repo root; keep it out of `public/`
  // and out of git.
  APP_CONFIG_STORAGE_LOCAL_ROOT = 'APP_CONFIG_STORAGE_LOCAL_ROOT',
  // Liara (S3-compatible) object storage — read only when the `s3` driver is
  // selected, and only server-side (`src/lib/storage/s3-driver.ts`). Names follow
  // Liara's platform convention rather than the `APP_CONFIG_` prefix (Benyamin,
  // 2026-09-07). ENDPOINT is the host with no bucket; the public *read* base
  // (bucket appended) is NEXT_PUBLIC_STORAGE_BASE_URL below.
  LIARA_ENDPOINT = 'LIARA_ENDPOINT',
  LIARA_BUCKET_NAME = 'LIARA_BUCKET_NAME',
  LIARA_ACCESS_KEY = 'LIARA_ACCESS_KEY',
  LIARA_SECRET_KEY = 'LIARA_SECRET_KEY',
  // Public read base for uploaded objects, e.g.
  // `https://storage.c2.liara.site/<bucket>`. NEXT_PUBLIC_* is inlined into the
  // client bundle at build time — the browser (the localStorage cart, etc.)
  // resolves image URLs from this, so it must be set at *build* and must equal
  // `${LIARA_ENDPOINT}/${LIARA_BUCKET_NAME}`. Empty ⇒ local-relative `/uploads`.
  NEXT_PUBLIC_STORAGE_BASE_URL = 'NEXT_PUBLIC_STORAGE_BASE_URL',

  // ── Error monitoring (Sentry) ───────────────────────────────────────────────
  // Sentry DSN. Empty (the default) disables the SDK entirely, which is what a
  // fresh clone and every `pnpm test` run should get. A DSN is public by design
  // — it identifies the project and nothing else — so NEXT_PUBLIC_ is correct.
  // The browser reads it inlined at BUILD time; the server reads it from the
  // process at RUNTIME, so a deployment has to set it in both places.
  NEXT_PUBLIC_SENTRY_DSN = 'NEXT_PUBLIC_SENTRY_DSN',
  // Which deployment an event came from: `production`. Only the production app
  // reports — staging leaves the DSN and this unset. Build-time, like the DSN.
  NEXT_PUBLIC_SENTRY_ENVIRONMENT = 'NEXT_PUBLIC_SENTRY_ENVIRONMENT',

  // ── Web analytics (self-hosted Umami) ───────────────────────────────────────
  // Full URL of the tracker script on our own Umami instance, e.g.
  // `https://analytics.bendev.ir/script.js`. One instance serves every project,
  // so the host is config, not a constant — it has already moved once.
  NEXT_PUBLIC_UMAMI_SCRIPT_URL = 'NEXT_PUBLIC_UMAMI_SCRIPT_URL',
  // The website id Umami issues per site. Not a secret (it ships in the page
  // source). Set on production only — staging leaves both empty, so its traffic
  // never lands in the real numbers. EITHER of
  // these two empty ⇒ no script tag at all, which is what a fresh clone, every
  // `pnpm test` run and local dev get. Both are inlined at BUILD time.
  NEXT_PUBLIC_UMAMI_WEBSITE_ID = 'NEXT_PUBLIC_UMAMI_WEBSITE_ID',
  // A view-only Umami user the admin insights page signs in as, server-side,
  // to read pageviews and traffic sources (`src/lib/umami/client.ts`).
  // Self-hosted Umami has no API keys, so it is a username and password: make
  // it a **view-only** user with access to this website and nothing else.
  // Runtime and never NEXT_PUBLIC_: the password must not reach a bundle. The
  // API host is the origin of NEXT_PUBLIC_UMAMI_SCRIPT_URL and the website is
  // NEXT_PUBLIC_UMAMI_WEBSITE_ID. Any of the four empty ⇒ the page shows sales
  // only, which is what local dev, tests and staging get.
  APP_CONFIG_UMAMI_USERNAME = 'APP_CONFIG_UMAMI_USERNAME',
  APP_CONFIG_UMAMI_PASSWORD = 'APP_CONFIG_UMAMI_PASSWORD',

  NODE_ENV = 'NODE_ENV',
  NEXT_PUBLIC_APP_URL = 'NEXT_PUBLIC_APP_URL',
}

type Func = {
  (key: VARS, required: true): string;
  (key: VARS, required: false, defaultValue: string): string;
};

// NODE_ENV and NEXT_PUBLIC_* vars must use static dot-access so the bundler
// can inline them in the browser bundle at build time. Dynamic process.env[key]
// is not statically replaced and would be undefined on the client.
// Add any new NEXT_PUBLIC_* VARS entries here.
const STATIC_INLINED_VARS: Partial<Record<VARS, string | undefined>> = {
  [VARS.NODE_ENV]: process.env.NODE_ENV,
  [VARS.NEXT_PUBLIC_APP_URL]: process.env.NEXT_PUBLIC_APP_URL,
  [VARS.NEXT_PUBLIC_STORAGE_BASE_URL]: process.env.NEXT_PUBLIC_STORAGE_BASE_URL,
  [VARS.NEXT_PUBLIC_SENTRY_DSN]: process.env.NEXT_PUBLIC_SENTRY_DSN,
  [VARS.NEXT_PUBLIC_SENTRY_ENVIRONMENT]:
    process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  [VARS.NEXT_PUBLIC_UMAMI_SCRIPT_URL]: process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL,
  [VARS.NEXT_PUBLIC_UMAMI_WEBSITE_ID]: process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID,
};

export const getEnvVariable: Func = (
  key: VARS,
  required: boolean,
  defaultValue?: string,
) => {
  const result =
    key in STATIC_INLINED_VARS ? STATIC_INLINED_VARS[key] : process.env[key];

  if (required && !result) {
    throw Error(`Environment variable ${key} is required and not set`);
  }

  return result ?? defaultValue!;
};

/** An on/off switch: exactly `true`, padding ignored, is on; anything else is off. */
export const getEnvFlag = (key: VARS): boolean =>
  getEnvVariable(key, false, '').trim() === 'true';

/**
 * A provider seam's driver name, trimmed, blank meaning `fallback`. An unknown
 * name throws rather than falling back: a deploy naming a driver that does not
 * exist must fail loudly, not run on the default.
 */
export const getEnvProvider = <const T extends readonly [string, ...string[]]>(
  key: VARS,
  providers: T,
  fallback: T[number],
): T[number] => {
  const configured = getEnvVariable(key, false, '').trim() || fallback;
  const parsed = z.enum(providers).safeParse(configured);
  if (!parsed.success) {
    throw new Error(
      `${key}="${configured}" has no driver. Known providers: ${providers.join(', ')}.`,
    );
  }
  return parsed.data;
};

export const isDevelopmentServer = () => {
  return getEnvVariable(VARS.NODE_ENV, false, '') === 'development';
};

/**
 * Every deployed build, staging included — `Dockerfile` sets NODE_ENV=production.
 * Not the negation of {@link isDevelopmentServer}: `test` is neither.
 */
export const isProductionServer = () => {
  return getEnvVariable(VARS.NODE_ENV, false, '') === 'production';
};

export const getAppBaseUrl = () => {
  const url = getEnvVariable(VARS.NEXT_PUBLIC_APP_URL, false, '');
  if (url) return url;

  // No silent localhost fallback in production. Better Auth derives both its
  // trusted origins (its CSRF check) and the `Secure` flag on the session
  // cookie from this URL — an unset value there would ship admin sessions on a
  // non-secure cookie and reject the real origin. NEXT_PUBLIC_* is inlined at
  // build time, so this has to be set as a build arg, not at container start.
  if (isProductionServer()) {
    throw Error(
      `Environment variable ${VARS.NEXT_PUBLIC_APP_URL} is required in production`,
    );
  }

  return 'http://localhost:3000';
};
