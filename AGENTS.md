# Smokey Shop — agent guide

Persian (RTL) pet-shop e-commerce for Iran. Prices in Toman, Jalali dates,
phone-OTP customers, Zarinpal + card-to-card transfer. This file is the repo's source
of truth for agents; `CLAUDE.md` is a symlink to it.

Planning lives in the Obsidian vault: `Projects/smokey shop/` — board
`Smokey Shop Plan`, facts `Smokey Shop Info`, stories in `stories/`. One story =
one branch. Read the story note before touching code.

## Stack

Next 16 App Router (React 19, TypeScript strict) · Hono `@hono/zod-openapi` +
Scalar mounted at `/api/[[...route]]` · Postgres + Drizzle (schema / DAO /
migrations) · Better Auth · Tailwind v4 + shadcn-style primitives · Vitest ·
ESLint 10 + Prettier · husky + lint-staged + commitlint · pnpm 11 / Node 24 ·
Docker for dev Postgres.

No CMS. The commerce schema is ours, in Drizzle; the admin panel is a custom
`/admin-panel` area built from the design prototype (see Layout).

## Layout

| Path | What |
| --- | --- |
| `src/app/(app)/` | Public storefront (its own chrome layout; the one root layout and `src/app/globals.css` sit at `src/app/`, shared with the admin panel). Every page lives in `(store)`, whose layout is the `APP_CONFIG_MAINTENANCE_MODE` gate; only `login/` sits outside it, so admins can sign in while the shop is closed |
| `src/app/(admin-panel)/` | Admin panel: `(protected)` pages behind `requireAdmin()`. Sign-in is the storefront's `/login` — there is one login for the whole site |
| `src/app/api/[[...route]]/` | Hono catch-all; Better Auth at `src/app/api/auth/[...all]/` |
| `src/db/schema/`, `src/db/dao/`, `src/db/migrations/` | Drizzle schema, DAOs, generated migrations. `dao/product-sql.ts` is the product listing's SQL vocabulary — the family scalars, the orderings, the category and pet scopes — composed by `ProductDao` and imported by nothing else |
| `src/lib/hono/` | API app, router factory, response envelope, routes |
| `src/lib/hono/middleware/` | Cross-cutting middleware: the `requireAdmin`/`requireAuth` guards, and the `/api/*` rate limiter (the one deliberate `app.use('*')` — see its mount comment) |
| `src/lib/auth/`, `src/lib/utils/env.ts` | Better Auth, env accessor |
| `src/lib/seo.ts` | What search engines read: root metadata, `absoluteUrl` (every canonical, sitemap `<loc>` and JSON-LD link), site JSON-LD, breadcrumbs, sitemap entries. Canonicals belong on pages: a layout's `alternates.canonical` makes every page without its own claim to be that one. The rest of SEO, each file headed by its own rules: `src/app/sitemap.ts` + `src/logic/seo/stocked-shelves.ts`, `src/features/storefront/product/product-seo.ts` + `shop-policy.ts`, `src/features/storefront/shop/shop-metadata.ts`, `src/components/json-ld.tsx` |
| `src/lib/sentry.ts` | The one `Sentry.init` options object, shared by all three runtimes (`register()` in `src/instrumentation.ts` for Node and edge, `src/instrumentation-client.ts` for the browser). Owns the privacy contract: explicit `dataCollection` opt-outs and the removal of the console-breadcrumb integration, without which every OTP in the server log rides along on the next event |
| `src/lib/umami/client.ts` | Server-only reader of our self-hosted Umami's API for the admin «پرطرفدارها» page (`src/logic/admin/product-insights.ts`): signs in as a view-only user (`APP_CONFIG_UMAMI_USERNAME`/`_PASSWORD`), caches five minutes, and answers `off`/`unavailable` instead of throwing, so the page always renders its sales |
| `src/lib/content/` | Storefront editorial content: the client-safe zod schemas + key enum + area map + `isVisible` (`site-content.ts`), the saved-link contract + `resolveLink` (`link.ts`; its id → slug targets load in `src/logic/content/link-targets.ts`), the typed defaults + `resolveContent` fallback (`defaults.ts`), and the header/footer request-time read `readSiteChrome` (`chrome.ts`, `await connection()`). Values live in the `site_content` table; the page-organized admin editor is `/admin-panel/content/[area]` |
| `src/features/<area>/<feature>/` | Feature components; route files stay thin |
| `src/hooks/` | Shared client hooks (`@/hooks`). `use-modal-dialog.ts` is the one wiring for every native modal `<dialog>` — mobile menu, cart drawer, shop filter sheet. `use-drag-reorder.ts` is the one drag-to-reorder — the product gallery's photos and the content editor's category picks: the pointer gesture carried by `window` listeners, the RTL arrow keys, focus following the moved handle and one polite live region, each trap documented beside its code. `use-hydrated.ts` says whether React has hydrated the caller: a server-rendered control whose tap must not be lost renders `disabled={!hydrated}`, since before hydration React drops it — the checkout's saved-address select, the retry-payment button (result and account order pages), the account order's «لغو سفارش» |
| `src/lib/catalog/variant.ts` | Product families: `displayTitle` (the **single** derivation used by the product heading, the admin list and the `order_items` snapshot), the label cap and the Persian refusals. A family is `products.variant_of` + `variant_label` — a member is an ordinary product row, so the cart, the stock decrement and `order_items` are untouched; the storefront lists `variant_of is null` and reaches members from the head's page |
| `scripts/create-admin.ts` | Grant admin by phone (`pnpm create-admin <phone> [name]`) — creates or promotes |
| `src/db/seed/`, `scripts/seed-catalog.ts` | Demo catalog seed (`pnpm seed-catalog`), idempotent; its images live in `public/products/`, plus the hygiene tile's `public/site/cat-hygiene.jpg` |
| `scripts/seed-shipping.ts` | Seed all 31 provinces + placeholder shipping rates (`pnpm seed-shipping`), idempotent (upserts by name, never resets a tuned fee). Migration `0011_seed_provinces` plants the same 31 in every environment — production cannot run this script — adding only what is missing and recognising a hand-typed spelling (spaces/ZWNJ) as the same province; pinned by `src/db/seed/shipping-migration.integration.test.ts` |
| `e2e/`, `playwright.config.ts` | Playwright E2E suite (`pnpm test:e2e`): the core-flow regression walk — see *End-to-end tests* under Testing standard |

The design prototype the storefront and the admin panel were ported from left
the tree in `37f0724`; the `design/…` paths in code comments point into it.
Read it from the commit before: `git show e0978e0:design/README.md` (screens
in `design/src/app/App.tsx`, tokens in `design/src/styles/theme.css`), or open
the Figma file it was exported from:
<https://www.figma.com/design/9HOHop6CYyUz1w8Xt6ahlU/Start-Working-on-Project>.

## Conventions

- **Always validate with zod (Benyamin's standing rule, 2026-08-31).** Every
  external input crosses a zod schema: API params/bodies, page `searchParams`,
  env access, storage payloads. Shared contracts live in ONE client-safe module
  that both sides import — derive, never hand-mirror (the pattern:
  `src/lib/catalog/product-query.ts`, consumed by both the Hono route and
  `shop-query.ts`; hand-mirroring caused a 500-class drift bug once already).
  Pages degrade invalid input via `.catch()`; APIs reject with 400.

- **DB access only through DAOs** in `src/db/dao/`. Multi-DAO operations go in
  `src/logic/` (create it when needed) — never in route handlers or components.
  Never write raw SQL. Schema change → `pnpm migration:generate` + review the SQL.
  A migration's journal `when` must be newer than every entry before it: the
  runtime migrator silently skips an older-dated one, so a merge conflict in
  `meta/_journal.json` is resolved by regenerating, never by renumbering with
  the old `when` (`src/db/migrations/journal.test.ts` pins the order).
- **API routes**: a `createRoute` definition plus a separate typed `RouteHandler`
  export in the same file (see `src/lib/hono/routes/health.ts`), registered with
  `app.openapi(route, handler)`. Sub-routers come from `createRouter()`.
- **Envelope**: every response is `{ status: 'success', data }` or
  `{ status: 'error', message, errors? }` (`src/lib/hono/envelope.ts`). Client
  components write with the `*Data`/`postForm` helpers in `src/lib/api-client.ts`
  (browser-only); server components read through `src/logic/` and the DAOs.
- **Env vars**: names live in the `VARS` enum in `src/lib/utils/env.ts`, template
  in `.env.example`. `NEXT_PUBLIC_*` must also be listed in `STATIC_INLINED_VARS`
  there. Never commit `.env`.
- **Route paths**: import from `src/lib/constant/paths.ts`.
- **Persian display formatting**: every number, price and date goes through
  `src/lib/format.ts` (`formatToman`, `formatNumber`, `toPersianDigits`,
  `formatJalali`, `formatJalaliYear`) — never a Persian numeral literal or an
  ad-hoc `toLocaleString` in a component, or the same screen ends up with two
  different thousands separators.
- **Styling**: Tailwind v4, CSS-first config in `src/app/globals.css`, which
  owns the tokens ported from the prototype's `theme.css` (see Layout). Merge
  classes with `cn()`.
  Fonts are **self-hosted** with `next/font/local` (`src/lib/fonts.ts` →
  `src/assets/fonts/`); `next/font/google` fetches from Google at build time
  and fails on Iranian infrastructure.
  Storefront and admin are `lang="fa" dir="rtl"` — use logical properties
  (`ms-*`/`me-*`, `start`/`end`), never `left`/`right`.
- **Persian UI copy** in components; identifiers, comments and commits in English.
- Interactive elements carry `data-umami-event="<page>-<element>-<action>"`,
  sent by `src/components/umami-tracker.tsx`. Umami's auto-track stays off: it
  cancels the click on every tracked `<a>` and reloads the page itself. The
  name is read off the nearest link or button, else the element clicked, never
  a container's (`trackedEventOf`). So it goes on the `<a>` or `<button>`
  whenever a tap can land inside one; on the form control itself when a
  `<label>` wraps or points at it, since the label forwards its click there;
  otherwise on the exact element tapped.
- Conventional commits (commitlint enforces the type list).

## Non-negotiables (from the vault note — these affect code, not just docs)

- **Money is integer Toman** stored as `bigint`. No floats, no decimals; convert
  only at the payment-gateway boundary — and in Google's structured data, which
  needs ISO 4217 `IRR` because Toman has no code: `rialForStructuredData` in
  `src/lib/seo.ts`, display-only and never a gateway amount.
- **Timestamps are UTC `timestamptz`**; render Jalali with
  `Intl.DateTimeFormat('fa-IR', { calendar: 'persian' })` — no date dependency.
- **An ordered product soft-deletes** (`is_active`), never hard-deletes. The
  admin's 🗑 deletes a product for real only when no `order_items` row and no
  family member (`variant_of`) points at it — both foreign keys restrict — and
  deactivates it otherwise; the server decides under the product's row lock
  (`src/logic/admin/product-removal.ts`) and answers which it did.
- **An order number is six random digits, never a count** (Benyamin,
  2026-11-01): the database draws it from `src/lib/orders/order-number.ts`'s
  range and `OrderDao.create` draws again on a clash, in a savepoint so the
  checkout survives. Orders from before keep their serial numbers.
- **Order items snapshot** title/SKU/unit price; shipping fee is snapshotted on
  the order — 0 for a courier order («ارسال با پیک», Tehran only, paid to the
  courier on delivery; `src/lib/orders/delivery-method.ts`). Orders move
  through an explicit state machine (`transitionOrder`,
  `src/logic/orders/state-machine.ts`), and every move a person or a sweep
  makes is one named command in `src/logic/orders/lifecycle.ts`, which owns
  its lock, guards, payment flip and after-commit SMS; routes only map its
  outcome. The Zarinpal edges stay in `src/logic/payments/`. Oversell prevention is one atomic
  `UPDATE … WHERE stock >= qty RETURNING`.
- **Payments** are keyed by gateway authority id; verification is server-side and
  idempotent (Zarinpal redirect → callback → verify; no webhooks).
- **Card to card waits for its receipt.** A card-to-card order is born
  `awaiting_receipt`; its first receipt accepts it into `processing`
  (`src/logic/orders/receipts.ts`, under the order's row lock), and the admins'
  new-order SMS goes out then, never at the create. The checkout locks
  «ثبت سفارش» until the transfer's screenshot is attached and uploads it right
  after the create, so a placed order is accepted at once. That screenshot is
  the one way a receipt arrives: a failed upload keeps the shopper on the
  checkout, whose button becomes «ارسال دوباره رسید» for that same order —
  once the create has answered 2xx nothing sends a second create or mints
  another Idempotency-Key
  (`src/features/checkout/use-checkout-submission.ts`, pinned by its test). That retry lives
  in the page, so `/checkout` resumes it from the server after a reload: the
  shopper's latest order still waiting, or the one `?resume=<id>` names,
  owner-checked (`findResumableReceiptOrder`) — past the wait too, until the
  sweep cancels it, as the receipt route takes its screenshot until then. A
  resend the server refuses with 409 (the order cancelled meanwhile) leaves
  for the order's page, which says why. The order
  pages show the receipt and never take an upload; an order whose screenshot
  never arrived states the 30-minute wait, links back to that retry with
  «ارسال رسید», and is cancelled when the wait runs out by the order sweeps
  the server runs every five minutes (`src/logic/orders/order-sweeps.ts`,
  started in `src/instrumentation.ts`; nothing to configure; the wait is
  `RECEIPT_WAIT_MS` in `src/lib/orders/receipt.ts`). The admin checks
  the receipt and ships, or cancels — every admin cancel carries a reason the
  shopper reads. «تأیید پرداخت» is the admin's word that the receipt checked
  out (`src/logic/orders/lifecycle.ts`; accepting a waiting order by
  hand says the same): the payment row flips to `paid`, the receipt reads
  «تأیید شد» and revenue counts the order from then. Shipping waits for it
  (`payment_unconfirmed`); `transitionOrder` still settles a payment left
  pending by an order shipped before that rule. A cancel after the confirm
  stays allowed (Benyamin, 2026-10-31): the receipt keeps «تأیید شد» and the
  admin's payment card raises «نیاز به بازپرداخت دستی», as it does for any
  paid payment on a cancelled order (`getAdminOrder`).
- **The shopper hears two stages, by SMS and on their order page.** Only
  the admin's accept says «پرداختی شما تأیید شد» (Benyamin, 2026-10-31): a
  `processing` order with no paid payment reads «رسید دریافت شد، در انتظار
  بررسی» (`orderStageBadge`, reading the order stage of
  `src/lib/orders/order-stage.ts`), and the `order-confirmed` SMS goes out
  on «تأیید پرداخت», on a hand accept, and on a Zarinpal order moved
  `paid → processing` — never at a receipt upload or a gateway verify. An
  order still `processing` at the release first hears it when confirmed.
  A post order shipped reads
  «تحویل پست داده شد» and sends `order-shipped` with the post's tracking code,
  which the admin must enter to ship it (`src/lib/orders/tracking.ts`, stored
  by the same CAS as `orders.tracking_code`). A courier order ships on one
  tap, reads «تحویل پیک داده شد» and gets no shipped SMS. Both SMS go to the
  account holder after commit and never reject
  (`src/logic/orders/notify-customer.ts`); each is skipped while its SMS.ir
  template id is unset. «شناسه پرداخت» is `paymentReference`: Zarinpal's ref
  id, or ten digits derived from a card-to-card payment's uuid — never stored.
- **A receipt is unlisted, not private.** Receipts live under `receipts/` in
  the same public bucket as the photos (Benyamin's decision, 2026-10-06), so
  what keeps one out of sight is that its URL never exists in the app:
  `imageSrc` and every driver's `url()` throw on a receipt key, the key is a
  fresh uuid no response carries, and bucket listing stays off. The only
  readers are the authenticated routes (the order's owner, 404 to any other
  customer; an admin), answering `private, no-store`; render one with a plain
  `<img>` on that route, never `next/image`.
- **A sale campaign prices products by writing them** (`Story - Black Friday
  Campaign`, Benyamin 2026-11-21). The admin's «کمپین حراج»
  (`/admin-panel/campaign`) gives each picked product its own sale price:
  saving writes `price` = sale and `old_price` = the price it had, snapshotted
  ONCE in `campaign_products` and never re-taken; dropping it or «پایان کمپین»
  puts the snapshot back (`src/logic/admin/campaign.ts`). Checkout knows
  nothing of campaigns. Prices are live from the save — only the home banner
  and `/sale` follow the window (start inclusive, end exclusive, Tehran wall
  clock at a fixed +03:30, `src/lib/campaign/campaign.ts`; either end may be
  blank, so the same campaign runs as an always-on discount, its badge and
  countdown each the admin's to switch off) — and while a
  product is on the campaign its price is the campaign's: the product API
  answers a price edit with 409 (`ProductOnSaleError`, under the row lock).
  **A discount code skips every sale-priced line** (any `old_price`, campaign
  or not): its percent, its fixed amount's clamp and its minimum are measured
  on the other lines (`discountableSubtotal`), in the preview and the order.
- **Cart is client-side** (localStorage) until checkout; the server re-prices and
  validates at order creation.
- **Rate limits**: every `/api/*` route is budgeted per caller per minute by
  `src/lib/hono/middleware/rate-limit.ts`, mounted **before the first route** —
  Hono runs a wildcard only for routes registered after it, so a later mount
  silently misses the public catalogue and the payment callback. `/api/health`
  and `/api/ready` are exempt. Budgets live in `RATE_LIMITS`; per-order payment
  attempts are capped separately by `MAX_PAYMENT_ATTEMPTS_PER_ORDER`. The caller
  is resolved through `src/lib/auth/client-ip.ts`, the ONE header list Better
  Auth's limiter also reads — the CDN's `X-Real-IP` is trusted only when
  `APP_CONFIG_TRUST_REAL_IP_HEADER` is on, which is safe only behind a
  locked-down origin whose Traefik trusts exactly the CDN's ranges. `/api/auth/*` is Better Auth's own and is never double-counted.
- **Authz**: admin pages go through `requireAdmin()` (`src/lib/auth/session.ts`)
  — a session alone is never authorization, since customers get sessions too.
  Admin API routes mount `requireAdmin` from `src/lib/hono/middleware/auth.ts`
  (401 without a session, 403 without the role); mount it with `app.use(path,
  requireAdmin)` **before** the route so the guard runs first (the reference is
  `PUT /api/shipping/rates/{provinceId}` in `src/lib/hono/index.ts`).
  Every customer-facing read/write is owner-scoped — take the id from
  `c.get('user')`, never from the URL or the body. `role` defaults to
  `customer` (`ROLES` in `src/db/schema/auth.ts`), is `input: false` everywhere
  a request can reach it, and is granted only by `pnpm create-admin`.
- **Auth is phone OTP, and only phone OTP.** Customers have no passwords and
  neither do admins; the plugin's password endpoints are in `disabledPaths`.
  Phone numbers are stored canonically as `+989xxxxxxxxx`
  (`src/lib/auth/phone.ts`) and the API accepts **nothing else** — clients
  normalize before sending, or one person ends up with two accounts. Any
  `?next=`-style redirect target goes through `safeNextPath`.
- **A correlated subquery's outer reference goes through a nested `sql`
  fragment**, never inlined into the scalar's own template. Drizzle renders
  `${products.id}` unqualified inside a select field, so in `from products fam`
  it binds to `fam.id` and the condition is silently false for every row — green
  on every empty database, wrong on a populated one. `FAMILY_SCOPE` and
  `MEMBER_SCOPE` in `src/db/dao/product-sql.ts` are the pattern, and the
  warning lives beside them; this cost a real bug once.
- **Persian search text** is normalized on write (ي→ی, ك→ک, ZWNJ) + `pg_trgm`.
- **Local-first**: everything must run locally with no third-party signup — SMS
  uses a console driver, uploads use local storage behind the storage interface.
  Hosting is an Iranian PaaS (Docker/plain Node); no Vercel-specific runtime, no
  AWS. S3-compatible object storage arrives later behind the same interface.

## Testing standard

- **Control characters are constructed, never typed (Benyamin, 2026-09-01).**
  When source must reference a control or invisible character (NUL, NBSP, ZWNJ
  as a *target* rather than Persian text, bidi controls), never place the
  literal byte in the file — tooling and reviews cannot see it, and generation
  tools have repeatedly emitted the raw byte where an escape was intended.
  Construct it instead: `'\u0000'` escapes in TS, `String.fromCharCode(0)` in
  tests, `chr(160)` in SQL probes, `U&`-escapes or ARE `\uXXXX` in migrations —
  then byte-verify the file (`cat -v`, `od -c`, or a high-byte grep) before
  committing. Persian content itself is of course written normally.

Every non-trivial function ships with unit tests covering all its aspects: happy
path, edge cases (empty/zero/max, Persian text, boundaries), error paths, invalid
input. Money, order-state and authz logic get exhaustive branch coverage — every
legal and illegal transition, oversell under concurrency, idempotent double
verify, cross-user isolation (IDOR). Tests assert behavior, not implementation; a
story is not done until its tests would fail if its logic broke. Tests sit next
to the code (`foo.test.ts`). Write the failing test first.

Vitest 5 clears every mock's call history before each test (`clearMocks` is on
by default), so a call recorded in `beforeAll` or at module top level is gone
by the time the test reads it — and a `not.toHaveBeenCalled()` against it
passes for nothing. Act inside the test body. It also fails a test whose
`resolves`/`rejects` is not awaited, and throws on a `vi.mock`/`vi.hoisted`
that is not at the top of the file.

Constraints (CHECK, unique, FK) and anything else the database itself enforces
cannot be proven against a mocked `db`, so those suites run against the dev
Postgres (`src/db/test-db.ts`). They skip only when `APP_CONFIG_DATABASE_URL` is
**unset**; if it is set and the server does not answer, the run fails rather
than skipping — a configured-but-down database is a broken environment, not a
green build. Bring it up with
`docker compose --file docker-compose-dev.yaml up --wait`. CI must provide
Postgres and set the variable, or it never exercises these suites at all.
A killed run never reaches its `afterAll` cleanup, so its active `test-…`
fixture products stay behind; vitest's globalSetup (`src/db/test-global-setup.ts`)
and `pnpm seed-catalog` switch off every active `test-…`/`e2e-…` product not
updated for an hour (`ProductDao.deactivateStaleTestProducts`) — keep those
prefixes for test-made products, and never give a real product one.

### Component tests

Harness: **`@testing-library/react` on the happy-dom environment vitest already
runs** — no second config, no browser mode, no `jsdom`. A `.test.tsx` next to
the component is picked up by `pnpm test` like any other suite. `user-event` and
`jest-dom` are deliberately absent: `fireEvent` plus `expect(input.value)` says
the same thing with two fewer dependencies. Browser mode was rejected as the
wrong size — it buys real layout and a real `<dialog>` at the cost of a browser
download in every CI run, and neither escape below needed either.

A client component MUST get one when its correctness lives in **wiring rather
than in a function**, i.e. no unit test can reach it:

- **Hydration-sensitive wiring** — anything whose first client render has to
  reproduce what the server sent. `useSyncExternalStore`'s server snapshot is
  the type case: `getServerCart`'s own unit test passes against the bug,
  because both candidates return an empty array and only the *choice* is wrong.
- **State-sync mechanisms** — state derived from something this component
  itself causes to change: a prop it writes back, or a platform observer
  watching what it renders. The window where intention and the source of truth
  disagree is where the bug lives, and it exists only at runtime.
- **URL-resync logic** — a control that writes the URL and reads it back.
  Debounces, in-flight navigation, Enter racing a timer.

Copy the pattern from `src/features/storefront/cart/cart-drawer.test.tsx`
(hydration), `src/features/storefront/shop/shop-search.test.tsx` (resync) and
`src/features/storefront/product/product-gallery.test.tsx` (a platform
observer: stub the global, capture the callback it was handed, and deliver the
batch a browser would — every target that crossed, each with its ratio, not
one hand-picked entry).
Four rules those two encode:

- **Verify the pin by reverting the bug.** A component test that still passes
  against the original defect is worth nothing — both escapes here were already
  "covered". Run the revert, watch it fail, restore.
- **Assert React's errors through `onRecoverableError`**, not a `console.error`
  spy. React 19 hands a recoverable error to `reportError` where the environment
  defines it and to `console.error` only otherwise. happy-dom does not define
  `reportError` today, so a spy happens to work — and goes silently blind the
  day happy-dom adds it, or the test runs anywhere that already has it. The
  explicit callback does not depend on that fallback.
- **Fake only the timers the component uses**
  (`vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })`). The full set
  hijacks React's own scheduling and is where flakiness comes from.
- **Mock at the module edge, never the logic under test.** `next/navigation`'s
  `useRouter().push` is a recorder; the test then re-renders with the real
  `parseShopQuery` of the pushed href, so the resync runs for real.

Still browser-verified at review/QA, not here: anything visual or platform —
RTL layout and logical properties, Persian font rendering, the native
`<dialog>`'s focus trap, Escape, backdrop and top-layer stacking (happy-dom
implements `<dialog>` only partly — keep assertions off `showModal()`), the
`body:has(dialog[open])` scroll lock, and real navigation.

No blanket retrofit: components without one of the three properties above are
covered by their pure modules' unit tests plus browser verification.

### End-to-end tests

`pnpm test:e2e` (Playwright, `e2e/`) is the core-flow regression walk, run at
1280px and again at 375px.

**Every new feature ships with E2E coverage (Benyamin's standing rule,
2026-09-14).** A story that adds or changes something a shopper or an admin
does adds or updates its spec in `e2e/`, in the same branch, covering the
story's acceptance criteria — and is not done until `pnpm test:e2e` is green
with it. Prove the spec like a component test: put the bug back, watch it
fail, restore. Only a change with no user-facing flow (a helper, a migration,
docs) is exempt.

- **A worktree has no `.env`**:
  `DOTENV_CONFIG_PATH=<main checkout>/.env pnpm test:e2e`.
- **Stop only the server you started (Benyamin, 2026-09-29).** A QA or cleanup
  step ends a dev server by the PID it launched (or `lsof -ti :<its port>`),
  never by pattern — `pkill -f next-server` also kills every other worktree's
  server, and on 2026-09-29 it took down a parallel session's E2E run mid-suite.

**Read [`e2e/README.md`](e2e/README.md)** before writing or changing a spec,
running the suite, chasing a red or flaky run, or cleaning up what a run
leaves in the dev database. It also lists the flows the suite does not
cover, which QA walks by hand when a story touches them.

## Quality gates — all must pass before a story is done

```bash
pnpm type-check      # tsc --noEmit
pnpm lint            # eslint .
pnpm format:check    # prettier --check ./src  (`pnpm format` writes the fixes)
pnpm test            # vitest run
pnpm test:e2e        # playwright test (dev Postgres up; see End-to-end tests)
pnpm build           # next build
```

A zero exit code is not "clean": deprecation and lint warnings count as failures.

In a checkout with no `.env` — every agent worktree — run the build gate as
`pnpm build:local`, which is also what the pre-push hook runs. It is `next build`
with the Dockerfile's throwaway build-time values (`APP_CONFIG_DATABASE_URL`,
`APP_CONFIG_AUTH_SECRET`, `NEXT_PUBLIC_APP_URL=http://localhost:3000`) filled in
for each one that neither the shell nor a `.env` file sets, so real values
always win. Nothing connects to the database or checks the secret while
building, but the URL is inlined into that output: build it to check, never to
deploy. Plain `pnpm build` fills nothing, so a real build without
`NEXT_PUBLIC_APP_URL` still fails.

## Local development

```bash
cp .env.example .env                # fill APP_CONFIG_AUTH_SECRET (openssl rand -hex 32)
pnpm install
pnpm app:dev                        # dev Postgres (Docker) + Next on :3000
pnpm migration:migrate              # first run, in a second terminal
pnpm seed-catalog                   # demo categories + products (safe to re-run)
pnpm seed-shipping                  # 31 provinces + shipping rates (safe to re-run)
pnpm create-admin 09121234567       # grant admin to a phone number
```

`http://localhost:3000` storefront · `/admin-panel` admin panel ·
`/api/reference` interactive API docs (non-production only). Sign-in is `/login`
for customers and admins alike; the console SMS driver prints the one-time code
to the server log, so no SMS account is needed locally.
Other commands: `pnpm drizzle-studio` and `pnpm migration:reset-dev` (nuke
volumes, re-migrate).
Running `next dev` on any port but 3000 needs `NEXT_PUBLIC_APP_URL` overridden
in the shell to match, or Better Auth rejects every POST with 403.
If a dev server reloads a page over and over (its HMR socket sends a reload
with "HMR hash mismatch"), the one cause seen so far is a Turbopack dev cache
left by an earlier server on the same build folder: stop the server, delete
`.next/dev/cache` and start it again. The E2E suite's own server runs with
that cache off (`e2e/README.md`).

Agent worktrees have no `.env` of their own: build there with
`pnpm build:local` (see Quality gates), and give the database-backed tests the
main checkout's with `DOTENV_CONFIG_PATH=<main checkout>/.env pnpm test`.

## Google Search Console

Agents read Search Console through its API, never through Benyamin's browser.
The property is the Domain property `sc-domain:smokeypetshop.ir` (in a URL
path: `sc-domain%3Asmokeypetshop.ir`). Access is the service account
`claude-gsc@smokey-projects.iam.gserviceaccount.com`, a **Full** user on that
property and holding no Google Cloud roles. Its JSON key is the base64 cloud
environment variable `GSC_SA_KEY_B64`. A session started before the variable
was saved does not see it.

- **Never print the key.** Decode it straight to a file in the session's
  scratch folder, `umask 077; printf '%s' "$GSC_SA_KEY_B64" | base64 -d > "$f"`,
  and never `cat` it or echo the variable.
- **Mint the token** with `gcloud auth activate-service-account --key-file="$f"`,
  then `gcloud auth print-access-token
  --scopes=https://www.googleapis.com/auth/webmasters.readonly`. `--scopes` is
  hidden from `--help` and takes only the full URI; the default
  `cloud-platform` token is refused. Run both with `CLOUDSDK_CONFIG=<scratch
  dir>`, since activating copies the key into gcloud's config, and delete that
  dir and `$f` when done. If the environment presets
  `CLOUDSDK_AUTH_ACCESS_TOKEN`, unset it for these commands so gcloud uses the
  service account.
- **Read-only by default:** use the `webmasters.readonly` scope. Mint
  `webmasters` (write) only to submit or delete a sitemap, and only when asked.
- **Host:** `searchconsole.googleapis.com`. Sites, sitemaps and
  `searchAnalytics/query` live under `/webmasters/v3/`, URL Inspection at
  `/v1/urlInspection/index:inspect`. `developers.google.com` is blocked from
  the cloud environment, so the docs cannot be fetched from there.
- **What the API reaches:** performance data (16 months; pass
  `dataState: "all"` for the last two days), URL Inspection (2,000 calls a day
  and 600 a minute per property), sitemaps, and the sites list. Core Web Vitals
  field data comes from the CrUX API instead.
- **What it does not reach:** Request Indexing, Removals, the aggregate Page
  indexing report (URL Inspection still answers per URL), the Links and
  Enhancements reports, manual actions, security issues, and users
  and settings. For those, tell Benyamin which URLs to act on in the UI.
- **Rotate** by adding a new JSON key on the service account, replacing
  `GSC_SA_KEY_B64` with it, then deleting the old key. **Revoke** by removing
  the service account under Search Console's Users and permissions.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
