# Shubhamkriti Jewels Backend

## Jewellery groups

Categories describe product types such as Rings and Bangles. Jewellery groups
describe browsing collections such as Gold, Silver and Diamond; a product can
belong to several groups. `metalCategory` continues to control metal/purity and
pricing independently.

The schema setup `20261202000000_jewellery_groups` creates group tables and default
Gold, Silver and Diamond groups. It does not backfill or reclassify products.
Apply the schema to the intended development database through the normal Prisma
workflow and regenerate the client before starting the updated application.

Admin group management is at `/jewellery-groups`, backed by
`GET/POST /api/v1/admin/catalogue/jewellery-groups` and
`PATCH /api/v1/admin/catalogue/jewellery-groups/:id`. Product create/update accepts
`jewelleryGroupIds`; omission on update preserves assignments, and `[]` clears
them on a draft. Publishing requires at least one active group. Gold/Silver metal
restrictions are validated, and groups with non-archived products cannot be
deactivated. Group edits and assignments use catalogue permissions and audit
events; they do not calculate or modify prices.

Public groups are available at `GET /api/v1/catalogue/jewellery-groups`.
Both product lists combine `jewelleryGroupId`, `categoryId`, `metalFamily`
(`GOLD` or `SILVER`), exact `metalCategory`, search and fulfilment filters before
counting and pagination. `metalFamily=GOLD` covers every supported gold purity.

## Database connection timezone

Prisma runtime connections must use UTC (UTC, Etc/UTC, GMT or Etc/GMT).
Startup verifies the session setting and fails closed if it is unsafe or cannot
be checked. The installed pg adapter formats Date inputs in UTC and normalizes
timestamptz offsets as UTC, so a non-UTC connection can shift database-generated
timestamps. Verify the runtime role and pooler connection setting through the
approved deployment process, including native and Prisma timestamp round trips.
Do not change production database settings or repair existing timestamps during
local verification. No migration is required for this startup guard.

## Milestone 5A catalogue integration

Use Node.js 22+ (verification runtime 22.17.1), pnpm 12 and the existing independent
backend package. `pnpm install --frozen-lockfile`, `pnpm prisma:generate`,
`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:e2e`,
`pnpm test:integration:db` and `pnpm build` are the separate verification commands.
Configure `.env` from `.env.example`; `pnpm start:dev` runs the API at the
configured PORT. Admin and storefront each have their own environment and process.
No production migration or database operation is authorized by local verification.

The versioned frontend wire contract is [contracts/MILESTONE_5A_API.md](contracts/MILESTONE_5A_API.md)
and `contracts/milestone-5a.ts`. Run `pnpm contracts:sync` to distribute identical
types, `pnpm contracts:check` to detect drift and `pnpm openapi:export` after the
production build to export the actual controller Swagger schemas. See the root
milestone implementation report for executed results rather than historical claims.

New public routes are `GET /api/v1/catalogue/products`,
`GET /api/v1/catalogue/products/:slug` and `GET /api/v1/catalogue/categories`.
Products must be ACTIVE in an ACTIVE category with an active default variant.
Draft/archived detail is 404. Live backend-calculated prices and stock availability
are independent: unavailable items remain discoverable; missing pricing has null
price and a customer-safe confirmation message, never a fabricated zero. Internal
rate/configuration/breakdown/reason/audit data is excluded. Supported public sorting
is newest/name_asc/name_desc; filters/pagination are documented in the contract.

Only SUPER_ADMIN and ADMIN are seeded, assignable and authoritative. Legacy Role
and AdminUserRole rows remain intact for history; legacy-role-only staff cannot log
in, refresh or access protected routes. Mixed accounts derive permissions only
from approved roles. Reassign affected staff through an authorized SUPER_ADMIN;
there is no automatic promotion. Existing own-role pricing permission checks and
last-SUPER_ADMIN safeguards remain enforced. Product-wide making charges retain
their existing scope; no pricing formula, tax or rounding policy was changed.

### Image byte storage

`POST /api/v1/admin/catalogue/products/:productId/media/upload` accepts multipart
`file`, `altText`, `displayOrder`, optional `isPrimary`, requiring
`catalogue.media.manage`. One JPEG/PNG/WebP up to 5 MiB is decoded and re-encoded
with sharp, checks declared MIME against decoded format, rejects animation and
oversized dimensions, and strips metadata/trailing payload. Client filenames and
paths are ignored; generated immutable keys are used. The original metadata-only
POST now returns 400 directing callers to upload bytes. Metadata PATCH, ordering,
primary-image updates and DELETE keep existing authorization/constraints/audits.

`MEDIA_STORAGE_PROVIDER=local` selects the initial ImageStorage adapter and
`MEDIA_STORAGE_ROOT` sets its server-controlled directory (default `./var/media`).
Never mount this directory as an executable/static public web root. The backend
serves `GET /api/v1/media/:filename` with a fixed image MIME, nosniff, inline and
no-store headers. Unpublished/private images require a live staff bearer with
catalogue.read; public image bytes require the same product eligibility as public
detail. Storefronts proxy these safe URLs; tokens need not enter browser JavaScript.
Public listings omit unbacked legacy media to avoid broken images.

Storage writes precede metadata/audit commit; failed metadata writes attempt
cleanup only after establishing that the new object has no committed reference.
Metadata deletion commits before physical deletion, so a failed storage delete
leaves a retryable orphan. Public Cloudinary or cached copies may still be
accessible until cleanup and CDN invalidation complete.
The filesystem and PostgreSQL are not a distributed transaction. Crashes or
storage failures may leave unreferenced bytes: authorized
`POST /api/v1/admin/catalogue/media/reconcile` retries deletion of objects older
than 24 hours with no media metadata and records staff/session/count in the audit.
Operate this maintenance endpoint as part of storage upkeep; cleanup failures are
reported through server logs. The age window protects in-progress uploads.

Production use of the local adapter requires durable storage, backup and a shared
volume if the API scales to multiple instances. The abstraction permits an
Cloudinary adapter now. See Product image storage and Cloudinary below for
configuration, visibility transitions and operational reconciliation.

PostgreSQL tests require `TEST_DATABASE_DISPOSABLE=true` and
`TEST_POSTGRES_ADMIN_URL` for an explicitly disposable
loopback PostgreSQL 18 service with database-creation privileges. Suites create
random test databases, apply existing migrations, then remove those databases.
Do not set this variable to Neon or a production database. Browser commands
`pnpm test:browser` and `pnpm test:browser:smoke` are separate checks; the complete
catalogue journey requires the disposable database and both frontend servers.

The backend is the REST API for the Shubhamkriti Jewels single-brand ecommerce platform. It is a NestJS modular monolith and is the only application permitted to communicate directly with PostgreSQL. The separate admin and storefront applications consume this API.

The runtime backend uses Neon-managed PostgreSQL exclusively. Persistent local
development databases and Docker-based database workflows are not supported;
the integration suites are the sole exception and create short-lived databases
on a loopback-only PostgreSQL 18 server. Prisma 7 provides the database client
and schema tooling.

## Architecture

All three Shubhamkriti Jewels applications are independent repositories and follow feature-based modular architecture. Business code is organized by capability rather than grouped globally by technical file type. The backend remains a NestJS modular monolith; this standard does not introduce microservices, CQRS, event buses, or a repository layer.

The backend contains shared infrastructure and focused feature modules:

```text
src/
├── main.ts
├── app.module.ts
├── app.setup.ts
├── config/
│   └── environment.validation.ts
├── health/
│   ├── health.controller.ts
│   ├── health.module.ts
│   └── health.service.ts
├── prisma/
│   ├── prisma.module.ts
│   └── prisma.service.ts
└── generated/
    └── prisma/
```

Generated Prisma Client files live under `src/generated/prisma/` and must not
be edited manually. Public catalogue, guest cart and checkout coexist with staff
authentication/admin APIs and customer OTP, registration, session, cart and checkout APIs.

The catalogue and pricing database schema is defined in `prisma/schema.prisma`.
Its versioned migrations are under `prisma/migrations/`. The currently deployed
Neon ledger/schema is not established by source inspection; verify it in GO 2.
The initial migration includes PostgreSQL-only constraints for
numeric ranges, INR-only launch pricing, option normalization and scoped
uniqueness, pricing-mode consistency, making-charge consistency, optional
stone-weight pairs, one default variant and primary image per product,
append-only history, product retention, and TRUNCATE protection. Keep those
handwritten checks, expression/partial unique indexes, deferred configuration
triggers, and protection triggers when reviewing future generated SQL; Prisma
schema syntax cannot represent them all. Product creation must therefore create
its default variant, all variant pricing rows, and its making-charge rule in the
same transaction before commit. Operational privileges, default switching,
atomic recovery, PostgreSQL-only guarantees, and the isolated test procedure are
documented in [prisma/MIGRATION_NOTES.md](prisma/MIGRATION_NOTES.md).

The inventory foundation adds one global balance per ready-to-ship-capable
variant, append-only stock movements, and expiring checkout reservations. The
focused services under `src/features/inventory/` own transactional stock-in,
stock-out, reservation, release, expiry, and consumption operations. A
scheduled worker discovers expired reservations in bounded batches and safely
releases them across multiple application instances. PostgreSQL row locks
serialize changes to a variant balance. Admin inventory reads and adjustments
are implemented; payment processing and fulfilment remain outside this scope.
Deployment of the inventory migrations requires environment evidence.
Movement semantics, database-only constraints, and the
concurrency strategy are documented in
[prisma/MIGRATION_NOTES.md](prisma/MIGRATION_NOTES.md).

The customer foundation adds persistent customer profiles and customer-owned
saved addresses under `src/features/customers/`. Contacts are normalized at the
service boundary, nullable, and intentionally non-unique. Address lifecycle and
default switching are transactional; normal removal is deactivation. There are
customer authentication APIs for OTP verification, registration and persisted
sessions, plus authenticated customer cart/checkout APIs. Customer management
and order-history UI are not implemented. Guest checkout remains independent
of registration. Orders have an optional customer relation and immutable
contact/address snapshots. The customers-and-addresses migration
deployment status must be verified separately; its constraints and deletion implications are
documented in [prisma/MIGRATION_NOTES.md](prisma/MIGRATION_NOTES.md).

The Cart feature under `src/features/cart/` exposes a guest cart API and keeps
cart intent separate from checkout and inventory reservations. Guest tokens are
256-bit opaque values returned once when a cart is initialized; only their
SHA-256 hashes are stored. Authenticated customer cart routes derive ownership
from the verified customer session and never trust a supplied customer ID. `src/features/pricing/` provides the
server-side price calculation used by Cart against the existing pricing schema.

The Checkout feature under `src/features/checkout/` previews and confirms guest
checkout without accepting customer identifiers or client prices. Confirmation
creates one unpaid order, immutable item/contact/address snapshots, and audited
inventory reservations in one transaction. `Order` is the historical aggregate;
the existing reservation-expiry and order-expiry services/workers coordinate
reservation release and awaiting-payment order expiry transactionally.

Future backend capabilities belong under `src/features/<feature>/`. A feature owns its Nest module, API controllers, business services, DTOs, interfaces, and feature-specific persistence code. Add only the files a feature needs; do not create empty feature folders or force every feature into an identical template. Features must consume other features through their exported API rather than importing internal files. Cross-cutting framework concerns may live under `src/common/`, while configuration and Prisma remain separate shared infrastructure.

For example, an implemented catalogue capability might evolve toward:

```text
src/features/catalogue/
├── catalogue.module.ts
├── catalogue.controller.ts
├── catalogue.service.ts
├── dto/
└── interfaces/
```

`PrismaModule` is intentionally not global. Any future feature that persists data must import it explicitly and inject the exported `PrismaService`. Nest reuses that shared module provider, so features must never instantiate their own Prisma clients. This keeps dependencies visible while maintaining one application Prisma client.

The admin and storefront keep Next.js route definitions in their respective `app/` directories. As functionality is added, feature-specific components, hooks, services, and types belong under `features/<feature>/`; only genuinely reusable UI belongs in shared component locations, and API clients, configuration, and generic utilities belong in shared infrastructure. Business-specific logic must not drift into generic utilities or another feature's internals.

The repositories do not share source imports, dependencies, tests, environment configuration, or deployment setup. The backend OpenAPI document is the source of truth for communication with admin and storefront clients.

## Technology stack

- Node.js 22+
- NestJS 12
- NestJS Schedule 12
- TypeScript 6
- pnpm 12
- Neon-managed PostgreSQL
- Prisma 7
- Vitest, Oxlint, and Prettier
- Swagger/OpenAPI

## Prerequisites

- Node.js 22 or newer
- pnpm 12 or newer (`corepack enable` can provide pnpm)
- Access to a Neon project and database branch

Confirm the tools are available:

```bash
node --version
pnpm --version
```

## Installation

From the `backend` directory:

```bash
pnpm install
```

## Environment setup

Create a local environment file. It is excluded from Git:

```powershell
Copy-Item .env.example .env
```

On macOS or Linux, use `cp .env.example .env`. Replace every placeholder in `.env` with values for your own development environment. A typical development configuration uses backend port `4000`, admin origin `http://localhost:3002`, and storefront origin `http://localhost:3000`.

Obtain both PostgreSQL connection strings from the **Connect** dialog for the appropriate project and branch in the Neon Console:

1. Copy the pooled connection string into `DATABASE_URL`. A pooled Neon hostname normally contains `-pooler`.
2. Select the direct (unpooled) connection and copy it into `DIRECT_URL`.

`DATABASE_URL` is the required connection string for application runtime traffic. `DIRECT_URL` is optional during normal application startup but required when running Prisma CLI schema and migration commands. The Prisma CLI loads `.env` through `prisma.config.ts` and uses only the direct connection.

At runtime, `PrismaService` reads only the typed `DATABASE_URL` setting and passes it to Prisma's PostgreSQL driver adapter. It connects when Nest initializes the module and disconnects during graceful application shutdown. Interactive transactions allow up to 10 seconds to acquire a connection and 15 seconds to execute, accommodating Neon connection startup while keeping waits bounded. `DIRECT_URL` is never read by the runtime service; it is isolated to Prisma CLI operations so migrations do not run through Neon's pooled endpoint.

Both connection strings contain credentials. Store them only in your ignored local `.env` file or an approved secrets manager, and never commit real credentials. The checked-in `.env.example` contains placeholders only.

Before starting updated backend code, apply the repository migrations to the
intended development database. Confirm that `DATABASE_URL` and `DIRECT_URL`
select the same Neon branch and database, with `DIRECT_URL` using the direct
(unpooled) connection from the Neon Console. Then run from `backend`:

```powershell
pnpm exec prisma migrate status
pnpm exec prisma migrate deploy
pnpm prisma:generate
```

`migrate status` reports pending migrations; `migrate deploy` applies them.
Restart the backend after updating. Prisma error `P2022` for
`ProductMedia.storageProvider` or `CustomerAccount.loginEmail` indicates that the
connected database lacks columns introduced by `20261129000000_cloudinary_media`
and `20261201000000_customer_identity`, respectively. Generating the client alone
does not apply database migrations. Production migrations require the approved
deployment process.

Core application variables are listed below.

| Variable       | Required at startup | Purpose                                                                 |
| -------------- | ------------------- | ----------------------------------------------------------------------- |
| `NODE_ENV`     | Yes                 | One of `development`, `test`, or `production`                           |
| `PORT`         | Yes                 | Backend HTTP port from 1 through 65535                                  |
| `DATABASE_URL` | Yes                 | Neon pooled PostgreSQL connection for application runtime               |
| `DIRECT_URL`   | No                  | Direct PostgreSQL connection reserved for migrations and administration |
| `CORS_ORIGINS` | No                  | Comma-separated HTTP(S) origins for direct browser calls               |

Omit `CORS_ORIGINS` when both frontends call the API through their servers. The backend disables CORS when the value is empty.

### Railway backend with email sign-in

In the backend service's Variables tab, replace the placeholders below with your own values. Railway supplies `PORT`.

```dotenv
NODE_ENV=production
DATABASE_URL=<pooled-postgresql-url>
JWT_ACCESS_SECRET=<independent-random-secret-at-least-32-characters>
AUTH_HASH_PEPPER=<independent-random-secret-at-least-32-characters>
RAZORPAY_MODE=test
RAZORPAY_KEY_ID=<rzp_test_key_id>
RAZORPAY_KEY_SECRET=<razorpay-test-key-secret>
```

`DIRECT_URL` is used by Prisma migration commands. To use Cloudinary for uploads, additionally set `MEDIA_STORAGE_PROVIDER=cloudinary` and the three `CLOUDINARY_*` credentials listed in the media section below.

Password recovery and payment or refund emails are disabled by default in production. To enable email delivery, configure the following values with your verified Resend sender and public frontend URLs.

```dotenv
PASSWORD_RESET_DELIVERY_ADAPTER=resend
RESEND_API_KEY=<resend-api-key>
RESEND_FROM_EMAIL=<verified-resend-sender>
PASSWORD_RESET_URL_BASE=https://admin.example.com/reset-password
CUSTOMER_PASSWORD_RESET_URL_BASE=https://shop.example.com/account/reset-password
```

Production defaults to disabled phone OTP. To offer SMS sign-in, set `OTP_DELIVERY_ADAPTER=twilio`, provide the four `TWILIO_*` settings in `.env.example`, and build the storefront with `NEXT_PUBLIC_ENABLE_PHONE_LOGIN=true`.

Inventory reservation expiry settings are optional and use these defaults:

| Variable                                                   | Default | Purpose                                                     |
| ---------------------------------------------------------- | ------- | ----------------------------------------------------------- |
| `INVENTORY_RESERVATION_EXPIRY_ENABLED`                     | `true`  | Enables startup and periodic expiry processing              |
| `INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS`            | `60`    | Seconds between scheduled invocations                       |
| `INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE`                  | `100`   | Maximum reservation attempts in one logical batch            |
| `INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN`         | `10`    | Safety limit on logical batches per scheduled run            |

All numeric settings must be positive integers. Set
`INVENTORY_RESERVATION_EXPIRY_ENABLED=false` to disable both the deferred
startup run and the periodic interval.

Cart settings are optional and use these defaults:

| Variable                           | Default | Purpose                                           |
| ---------------------------------- | ------- | ------------------------------------------------- |
| `CART_TTL_DAYS`                    | `30`    | Days of inactivity before a cart expires          |
| `CART_MAX_ITEM_QUANTITY`           | `10`    | Maximum quantity of one variant in one cart       |
| `CART_CLEANUP_ENABLED`             | `true`  | Enables startup and periodic expired-cart cleanup |
| `CART_CLEANUP_INTERVAL_SECONDS`    | `3600`  | Seconds between cleanup invocations               |
| `CART_CLEANUP_BATCH_SIZE`          | `100`   | Maximum carts deleted in one batch                |
| `CART_CLEANUP_MAX_BATCHES_PER_RUN` | `10`    | Safety limit on batches per invocation            |

Numeric settings must be positive integers. `CART_TTL_DAYS` is capped at 365
and `CART_MAX_ITEM_QUANTITY` at 1000 by environment validation.

Checkout uses these additional optional settings:

| Variable                                     | Default | Purpose                                               |
| -------------------------------------------- | ------- | ----------------------------------------------------- |
| `CHECKOUT_RESERVATION_TTL_MINUTES`           | `15`    | Minutes every unpaid order remains awaiting payment   |
| `CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES` | `15`    | Minutes a server price acknowledgement remains usable |
| `ORDER_EXPIRY_ENABLED`                       | `true`  | Enables startup and periodic unpaid-order expiry       |
| `ORDER_EXPIRY_INTERVAL_SECONDS`              | `60`    | Seconds between order-expiry invocations               |
| `ORDER_EXPIRY_BATCH_SIZE`                    | `100`   | Maximum order attempts in one logical batch            |
| `ORDER_EXPIRY_MAX_BATCHES_PER_RUN`           | `10`    | Safety limit on batches per scheduled invocation       |

Both TTL values must be integers from 1 through 1440. PostgreSQL time is
authoritative for acknowledgement eligibility and order/reservation expiry.

## Inventory reservation expiry worker

The worker schedules one deferred run after application startup and then runs
at the configured interval. It never performs cleanup synchronously during
Nest application initialization and prevents overlapping invocations inside
one process.

Each standalone reservation attempt has its own database transaction. It
selects one unlinked `ACTIVE` reservation whose `expiresAt` is at or before PostgreSQL
`CURRENT_TIMESTAMP` using `FOR UPDATE SKIP LOCKED`, then locks the related
inventory row. Database time is authoritative; JavaScript time is not used for
eligibility. Reservation locks always precede inventory locks, matching manual
release and consumption.

The transaction decreases only `quantityReserved`, transitions the reservation
to `EXPIRED`, and writes its `RESERVATION_RELEASE` movement atomically. Multiple
application instances can divide work without double release or duplicate
movement records.

Order-linked reservations are deliberately excluded. The order-expiry worker
owns checkout lifecycle: it locks one eligible unpaid `AWAITING_PAYMENT` order,
then all active linked reservations, then their inventory rows in deterministic
identifier order. It releases every active reservation, writes one audited
`RESERVATION_RELEASE` movement per release, and transitions the order to
`EXPIRED` in one transaction. `FOR UPDATE SKIP LOCKED` divides work across app
instances; one failed order rolls back completely and is retried on a later run.
The overlap guard and shutdown hook clear timers and await an active run.
MADE_TO_ORDER-only orders use the same scan even though they have no reservations.

A failed reservation rolls back only its own transaction. It is excluded from
further attempts in the same scheduled run, allowing later reservations to
progress, and remains `ACTIVE` for retry by a later run. Batch and maximum-batch
limits bound all work and retries; reaching either safety boundary leaves
remaining rows for the next run.

Both database URLs must use the `postgresql://` or `postgres://` scheme. Keep Neon's `sslmode=require` query parameter and URL-encode special characters in usernames or passwords.

Application startup fails with a readable validation error when required configuration is missing or invalid.

## Run the backend

Development watch mode:

```bash
pnpm start:dev
```

Production-style local run:

```bash
pnpm build
pnpm start:prod
```

All REST routes use the `/api/v1` prefix.

## Cart API

The public API currently supports guest ownership only:

| Method   | Route                        | Purpose                    |
| -------- | ---------------------------- | -------------------------- |
| `POST`   | `/api/v1/carts/guest`        | Initialize a guest cart    |
| `GET`    | `/api/v1/cart`               | Retrieve and revalidate it |
| `POST`   | `/api/v1/cart/items`         | Add/increment a variant    |
| `PATCH`  | `/api/v1/cart/items/:itemId` | Set an item quantity       |
| `DELETE` | `/api/v1/cart/items/:itemId` | Remove an item             |
| `DELETE` | `/api/v1/cart/items`         | Clear the cart             |

Initialization returns the raw `guestToken` once. Send it on every later cart
request in the `X-Cart-Token` header. Tokens are deliberately excluded from URLs
and application logs, and cart responses use `Cache-Control: no-store`. A bad,
foreign, or expired token receives the same not-found response. Clients should
store the token as sensitive session data. Guest-to-customer cart merging is not
implemented. Customer identity for the implemented authenticated cart routes
is derived from the verified session.

Example revalidated cart response:

```json
{
  "cartId": "53544e6c-f375-416d-9dc4-bd565c7c3713",
  "expiresAt": "2026-12-04T00:00:00.000Z",
  "currency": "INR",
  "items": [
    {
      "itemId": "8968fc34-39a1-47b7-8abf-68fd5af35273",
      "variantId": "03625027-851c-43cc-9721-f31fb33df929",
      "product": { "name": "Ring", "slug": "ring", "primaryImage": null },
      "variant": { "sku": "SKU-RING", "options": [] },
      "fulfilmentType": "READY_TO_SHIP",
      "quantity": 2,
      "pricing": {
        "status": "AVAILABLE",
        "unitPrice": "125.00",
        "breakdown": {
          "pricingMode": "FIXED",
          "fixedSellingPrice": "125.00",
          "metalRateId": null,
          "metalRateAmount": null,
          "metalRateBasisWeight": null,
          "metalRateBasisUnit": null,
          "metalValue": null,
          "makingCharge": null,
          "components": []
        }
      },
      "lineTotal": "250.00",
      "availability": {
        "status": "AVAILABLE",
        "stockCheckApplied": true,
        "availableQuantity": 4
      }
    }
  ],
  "subtotal": "250.00",
  "pricingComplete": true,
  "validForCheckoutHandoff": true
}
```

Every mutation response and retrieval recalculates pricing on the server. Fixed
prices use the current configured fixed selling price. Dynamic prices use the
latest INR metal rate effective at PostgreSQL `CURRENT_TIMESTAMP`, normalized
net metal weight, the product making-charge rule, and fixed variant components.
Price changes are intentionally visible on the next response; carts contain no
price snapshot. If configuration or a current metal rate is unavailable, the
item reports `INSPECTION_REQUIRED`, its unit/line price is `null`, and the cart
subtotal is `null` rather than a misleading partial total. Other pricing errors
fail the response instead of silently omitting an item.

Every response also rechecks product, category, variant, and stock state. Stable
item availability codes are `AVAILABLE`, `INSUFFICIENT_STOCK`, `UNAVAILABLE`,
and `INSPECTION_REQUIRED`. `READY_TO_SHIP` and `BOTH` use the existing inventory
balance; `MADE_TO_ORDER` does not apply a ready-stock check. Stale items remain
in the cart at their requested quantity so the storefront can explain the
problem. Cart operations never create an `InventoryReservation` or
`InventoryMovement` and never change on-hand or reserved quantities. Checkout
confirmation revalidates the cart and creates reservations itself.

The 30-day TTL is set and extended with PostgreSQL time. Successful add,
quantity-change, remove, and non-empty clear operations extend it; reads,
same-quantity updates, and empty clears do not. Expired carts are unusable. The
existing Nest scheduler runs bounded cleanup batches with `FOR UPDATE SKIP
LOCKED`, so multiple application instances can divide work and skip a cart that
is being modified.

## Checkout API

Both endpoints require the guest cart's `X-Cart-Token` header:

| Method | Route                       | Purpose |
| ------ | --------------------------- | ------- |
| `POST` | `/api/v1/checkout/preview` | Revalidate fulfilment, catalogue, pricing, and stock without reserving |
| `POST` | `/api/v1/checkout/confirm` | Atomically create one unpaid order and reserve stock |

Confirmation also requires a client-generated UUIDv4 in `Idempotency-Key`.
Reusing the key with the same normalized request returns the original order;
reusing it with different fulfilment/contact/address data returns
`IDEMPOTENCY_CONFLICT`. A cart can create only one order, including under
concurrent double submission.

Example pickup request:

```json
{
  "fulfilmentMethod": "SHOWROOM_PICKUP",
  "contact": {
    "recipientName": "Asha Rao",
    "email": "asha@example.com",
    "phone": "+919876543210"
  }
}
```

`HOME_DELIVERY` additionally requires `deliveryAddress` with address line 1,
locality, city, state, postal code, and an ISO two-letter country code. Guest
checkout never creates a `Customer`. Showroom pickup has no branch, date, or
time-slot selection because those concepts are not represented. Delivery-zone
eligibility, shipping fees, delivery promises, tax, discounts, and coupons are
future decisions.

Preview is informational and never reserves inventory. It returns line-level
availability/errors and omits subtotal/total whenever any line needs inspection
or manual quotation. A successful preview also returns
`priceAcknowledgement: { token, expiresAt }`. The opaque 256-bit token is stored
only as a SHA-256 hash and is bound to that cart plus a deterministic hash of
line identities, product/variant data, quantities, exact decimal prices, and
pricing breakdowns. Confirmation requires `priceAcknowledgementToken`, repeats
every critical check, and recalculates all prices inside one repeatable-read
transaction. Dynamic items persist the
selected metal-rate identifier and rate basis in their pricing breakdown; every
order item stores immutable product, SKU, option, metal, weight, price, and
breakdown snapshots.

If the recalculated snapshot differs, confirmation returns HTTP 409 with
`code: "PRICE_CHANGED"`, a message, and `latestPricing` containing a fresh
acknowledgement. It creates no order or reservation and leaves the cart active.
The client must display the new authoritative pricing and resubmit with the new
token. Invalid, expired, or cross-cart tokens return
`INVALID_PRICE_ACKNOWLEDGEMENT`. Client prices and totals are never accepted.

Stock for `READY_TO_SHIP` and `BOTH` is reserved only at confirmation;
`quantityOnHand` remains unchanged until later reservation consumption.
`MADE_TO_ORDER` items create no artificial inventory record or production
reservation. New orders are `AWAITING_PAYMENT` and `UNPAID`, and every order has
its own database-timed `expiresAt`; `reservationExpiresAt` remains nullable API
compatibility metadata for stock-backed orders. There is no payment gateway or
successful-payment flow in this phase. When the order worker expires an order,
it releases all remaining active linked reservations and transitions the order
to `EXPIRED` in the same transaction.
Checked-out carts and their items are retained and cannot be reused or mutated.

## Product image storage and Cloudinary

Apply the additive `20261129000000_cloudinary_media` migration through the normal
deployment process before deploying the new backend. It adds provider identity,
version, dimensions, format, byte size, delivery type and processing status to
`ProductMedia`; existing rows remain `local` and `READY`. It does not move or
delete images. Run `pnpm prisma:generate` after updating the schema.

Set `MEDIA_STORAGE_PROVIDER=cloudinary` and backend-only `CLOUDINARY_CLOUD_NAME`,
`CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. Startup rejects missing/blank
credentials when Cloudinary is selected. `local` remains the default and an
explicit development/fallback provider; provider failures do not silently route
new uploads elsewhere. Retain `MEDIA_STORAGE_ROOT` and its existing persistent
volume: reads and deletion route according to each media row, including after
changing the default provider. Keep credentials available while Cloudinary rows
exist, even when new uploads use local storage. Set Storefront's public
`NEXT_PUBLIC_MEDIA_CLOUD_NAME` to the same delivery account identifier before
building; this identifier appears in public URLs. Neither frontend needs an API
key, secret, upload preset, or signature. Admin configuration is unchanged.

Uploads still use the authenticated multipart backend API and existing
`catalogue.media.manage` permission. JPEG, PNG and WebP require matching decoded
content, at most 5 MiB and 25 million pixels, and a single frame. Sharp applies
EXIF orientation, strips metadata and re-encodes before storage. Images use
generated, non-overwriting IDs under `shubhamkriti/products/{productId}/`.
Public API callers cannot register remote URLs or edit storage identities.

New Cloudinary assets begin with `authenticated` delivery. Staff previews use
the existing `/media/:filename` backend route with `catalogue.read`; signed
original URLs are fetched only inside the backend. A product becomes public
only when ACTIVE, its category is ACTIVE and it has an active default variant.
Publication changes Cloudinary delivery to `upload`, preserving its immutable
asset ID. The public projection emits versioned URLs only for READY, published
assets and excludes internal storage fields. Product status and variant changes
mark cloud media PENDING in the same database transaction, so stale media URLs
are excluded until synchronization succeeds.

Product updates and archiving attempt visibility synchronization after their
database commit. A startup/60-second worker retries pending/mismatched rows in
batches of 100, ordered with a rolling cursor; scheduled work is disabled in
test environments. A durable PENDING marker and the existing catalogue advisory
lock protect recovery when Cloudinary succeeds but the final database update
fails. Originals for drafts and archived products use authenticated delivery;
archiving retains their media rows and bytes and rejects further uploads.
Withdrawal may be delayed by provider outages and retry processing. Previously
public images must never be treated as confidential again.

Cloudinary deletion and visibility changes send `invalidate=true`. Invalidation
is asynchronous, and browser/proxy/search caches can retain previously public
copies. This does **not** promise immediate removal of cached images. New URLs
include Cloudinary's version; uploads never overwrite an existing identity, and
no arbitrary cache-busting query parameters are added. See Cloudinary's
[invalidation documentation](https://cloudinary.com/documentation/invalidate_cached_media_assets_on_the_cdn).

Confirmed validation/constraint rejections attempt immediate upload cleanup,
including ambiguous provider failures before database persistence starts.
Unknown DB commit outcomes retain the asset for reconciliation even when an
immediate read cannot yet see its row. Physical deletion follows the metadata transaction; failed
provider deletion is logged for retry and never rolls back a committed metadata
change. An authenticated staff operator with `catalogue.media.manage` can call
`POST /api/v1/admin/catalogue/media/reconcile`: it
removes unreferenced assets older than 24 hours in local storage and the scoped
Cloudinary prefix only when `CLOUDINARY_RECONCILIATION_ENABLED=true`. The flag
defaults to `false`: no Cloudinary asset listing or orphan deletion occurs until
an operator independently verifies dedicated account ownership per environment.
It is a safety gate, not an isolation guarantee. Local orphan cleanup remains
available. When enabled, it paginates authenticated/public Cloudinary resources,
checks database references before deletion, and audits reconciliation intent
and completion. Run this endpoint periodically through your existing operations
scheduler and after storage outage alerts. Orphan cleanup is operator-triggered;
the automatic visibility worker does not delete orphaned assets. No existing
images are migrated or removed by enabling the provider.

Media upload returns the committed metadata with `processingStatus=PENDING` for
Cloudinary. Publication is never awaited in upload, product status/archive, or
variant requests. The existing worker scans at startup and every 60 seconds,
publishes/withdraws under the catalogue lock, and records READY only after the
provider identity is verified and the DB transaction commits. Provider/DB
failures retain PENDING for retry, including after process restarts. Storefront
projections and anonymous byte reads omit PENDING/private Cloudinary images;
authorized Admin previews remain available and
Admin polls product details while processing is pending. No new schema fields
are required by this reliability change; the existing Cloudinary schema must
already be present in the target database.

The starting deadlines are browser upload 120s, Admin `MEDIA_PROXY_TIMEOUT_MS`
75s, and backend `MEDIA_REQUEST_TIMEOUT_MS` 60s. These are application defaults,
not verified hosting limits. Confirm ingress/platform body limits exceed the
6 MiB proxy envelope and 5 MiB file, that ingress request durations exceed the
configured deadlines, and that persistent processes execute the worker. The
proxy counts request-body receipt and authentication against its media budget,
forwards only the remaining milliseconds (less a 5s response margin), and the
backend clamps the budget to its own maximum. Provider operations use at most
15s each and reserve 30s for DB acquisition (up to 10s), transaction (15s), and
response handling. Read-only queries can time out; DB writes are never raced
against an HTTP timer. Media transactions receive the remaining budget for
connection acquisition and execution, and recheck cancellation after acquiring
the catalogue lock, before changing data. An incomplete multipart request is
disconnected at the receipt deadline before the upload handler can run. Cleanup
after an uncertain provider/DB outcome has a
separate 10s bound; unsuccessful cleanup is logged for later reconciliation.
The worker has a 55s operation budget with 5s reserved for commit, and its
transaction is capped at 50s with 5s acquisition wait. Its remote calls still
hold the existing catalogue lock; monitor contention and pending age.

Disconnects stop new provider work, without rolling back a known committed
upload. Lost DB acknowledgements are checked against the generated media URL;
if the committed row is found it is returned and its bytes are retained. Lost
HTTP responses are reported as UNKNOWN by the proxy. Admin never replays an
upload automatically: it refreshes the product and requires explicit review
before enabling another submission. Check for an existing image before retrying.
An upload that timed out remotely may appear later; reconciliation is still
required after outages and must remain disabled until account isolation is proven.

Browser session locks protect loading/rotating credentials and logout, rather
than long media forwarding. Late 401 responses compare the credential snapshot
under the lock and cannot erase a newly rotated session. Lock waits expire
after 5s. Expiry cleanup also takes the same lock and skips busy vaults. Locks
are never stolen based on age: a slow or paused live owner must not lose
exclusivity. After a process crash, an operator must confirm every
possible owner is stopped before removing that exact session's `.lock`
directory from the private shared vault. Restarting an owner alone does not
prove that other replicas have stopped. Do not schedule age-based lock deletion.

Rollback must retain a Cloudinary-aware release, metadata, credentials and the
Storefront account allowlist. Selecting local only changes new uploads and
requires a durable shared `MEDIA_STORAGE_ROOT`; it does not undo public assets
or disable visibility processing. Keep Cloudinary orphan scans off if ownership
is unverified. Never roll back to code that cannot read existing Cloudinary rows.
Verify database identity/schema, scheduler ownership, shared session storage,
ingress limits and a compatible rollback release before deployment. Repository
configuration alone does not establish these production properties.

Storefront retains Next.js Image with an account/path allowlist. Cloudinary
loaders generate responsive `c_limit,w_*,f_auto,q_auto:good` URLs for listings and
thumbnails; detail main photography uses `q_auto:best` to favor fine jewellery
detail at higher byte cost. Width-only scaling and CSS contain preserve full
pieces and aspect ratios. Only the initial main image is preloaded; thumbnails
and later main images use lazy loading. Check best/good visually against your
real photography and bandwidth budget before changing this policy.

Tests use disposable loopback PostgreSQL and isolated Cloudinary transport. For
an account-level smoke check after `pnpm build`, run
`node scripts/cloudinary-smoke.mjs` from backend. It uploads one generated test
asset, checks private preview/public responsive delivery and withdrawal, then
deletes only that new test asset; it never accesses a database or enumerates
existing assets. Cloudinary strict transformation restrictions must permit the
documented responsive transformations.

For live acceptance across all three applications, run
`node scripts/cloudinary-acceptance.mjs` after building the backend, with
`TEST_POSTGRES_ADMIN_URL` pointing to the disposable loopback PostgreSQL 18
cluster. The script creates an isolated database and frontend servers, uploads
only new test images through Admin, checks previews, publication, Storefront
responsive rendering and deletion, then cleans up its test assets and database.
Set `BROWSER_COMPILER=turbopack` if webpack cold startup stalls on Windows;
`BROWSER_STARTUP_TIMEOUT_MS` controls the bounded readiness timeout. Evidence is
written to `.tmp/cloudinary-verification/` at the workspace root. This command
is an explicit live check; normal test suites never require Cloudinary access.

## Health endpoint

```text
GET http://localhost:4000/api/v1/health
```

The response contains only application status, application name, current environment, and an ISO timestamp. It does not currently test PostgreSQL connectivity or expose configuration details.

## Swagger and OpenAPI

In `development` and `test` environments:

- Swagger UI: `http://localhost:4000/api/v1/docs`
- OpenAPI JSON: `http://localhost:4000/api/v1/openapi.json`

Swagger is disabled when `NODE_ENV=production`. The JSON endpoint is intended for future frontend client generation and integration.

## Available scripts

| Script                 | Purpose                                          |
| ---------------------- | ------------------------------------------------ |
| `pnpm build`           | Create the production build in `dist`            |
| `pnpm prisma:generate` | Generate Prisma Client in `src/generated/prisma` |
| `pnpm typecheck`       | Type-check without emitting files                |
| `pnpm start`           | Start the NestJS application once                |
| `pnpm start:dev`       | Start in watch mode                              |
| `pnpm start:debug`     | Start in debug watch mode                        |
| `pnpm start:prod`      | Run the compiled production build                |
| `pnpm lint`            | Run type-aware Oxlint checks                     |
| `pnpm format`          | Format source and test TypeScript                |
| `pnpm format:check`    | Check TypeScript formatting                      |
| `pnpm test`            | Run unit tests                                   |
| `pnpm test:watch`      | Run unit tests in watch mode                     |
| `pnpm test:cov`        | Run unit tests with coverage                     |
| `pnpm test:e2e`        | Run API end-to-end tests                         |
| `pnpm test:integration:db` | Run catalogue/pricing, inventory, expiry, and customer tests in disposable local PostgreSQL databases |

## Troubleshooting

- **Environment validation fails:** confirm `.env` exists, has no placeholders, and defines every required variable. CORS values must be origins such as `http://localhost:3000`, without paths.
- **Database URL validation fails:** copy the appropriate connection string from Neon again, confirm it uses `postgresql://` or `postgres://`, and preserve the `sslmode=require` query parameter.
- **Database authentication fails:** confirm the connection string belongs to the intended Neon project and branch. Rotate exposed credentials in Neon rather than committing or sharing them.
- **Port already in use:** change the backend `PORT` value.
- **Dependencies behave inconsistently:** use Node.js 22 and pnpm 12, then rerun `pnpm install --frozen-lockfile`.
- **Swagger returns 404:** it is intentionally unavailable when `NODE_ENV=production`.

## GO 1 recovery and verification boundaries

Password-reset requests use the existing AuthAttempt ledger and ordered PostgreSQL
advisory transaction locks: 5 requests per normalized email per hour, 25 per IP per
hour; confirmation allows 10 attempts per token per 15 minutes, 50 per IP. Limits
include unknown accounts and invalid tokens, and apply across Backend instances
sharing PostgreSQL. Behind the Admin BFF, the backend sees the BFF peer IP unless
a trusted proxy topology is explicitly configured; never trust arbitrary forwarded
client IP headers. Verify expected throughput/topology during GO 2.

Reset tokens are checked before Argon2 hashing and rechecked under a row lock
before atomic consumption, password replacement, session revocation and audit.
Invalid/expired/reused tokens do not trigger hashing. Hashing keeps the existing
Argon2 policy. Configuration failures affect all recovery requests; transient
delivery failures invalidate the undelivered token and return the same accepted
response as an unknown account. Accepted does not promise email delivery.
When email delivery is enabled in production, Resend requires credentials, a
verified sender and PASSWORD_RESET_URL_BASE pointing to the Admin /reset-password
route. Development uses the existing capture adapter.

Database integration requires an operator-verified empty, disposable loopback
PostgreSQL 18 service with CREATE DATABASE rights, no production data, no tunnel
to Neon, and no production environment loaded. Set TEST_DATABASE_DISPOSABLE=true
and TEST_POSTGRES_ADMIN_URL only in that isolated test process. All suites create
random databases; cart/checkout replay every migration in lexical order through
20261129000000_cloudinary_media and assert all ten media columns and three enums.
Other integration fixtures using Prisma migrate deploy override both connection
URLs with their newly created database. The opt-in flag alone is not deployment
proof. Do not run these suites until the operator has verified these conditions.
The retained `test/catalogue-pricing-authorization.e2e-spec.ts` also uses real
PostgreSQL and migrations: it belongs to `test:integration:db` and is explicitly
excluded from the database-free `test:e2e` configuration. It is not retired or
silently skipped; execute it with the other guarded database tests in GO 2.
GO 1 does not verify any live database ledger, Cloudinary account, production
volume, delivery configuration, or production deployment.
