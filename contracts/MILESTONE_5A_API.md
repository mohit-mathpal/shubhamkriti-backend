# Milestone 5A HTTP contract

All backend routes below use `/api/v1`. Canonical TypeScript wire shapes: `milestone-5a.ts`. Run `node scripts/sync-contracts.mjs` from backend and check in both generated frontend copies and the identical domain-parameterized browser session engine. `--check` detects drift. Applications have independent manifests, locks, environments and builds. Existing DTO validation and Swagger `/api/v1/docs` / `/api/v1/openapi.json` are authoritative for protected routes. `node scripts/export-openapi.mjs` exports the actual built controllers/DTOs without loading runtime environment secrets or connecting to a database. This document records the shared frontend subset and public projection; do not serialize full Prisma records publicly.

## Common semantics

JSON decimal money/weight/rate fields are strings. Monetary totals use the existing PricingService with Decimal and ROUND_HALF_UP; clients never submit calculated selling totals. JSON rejects unsupported fields. IDs use UUID validation; slugs use lower-case hyphenated identifiers. Errors follow Nest `{ statusCode, message, error? }`: 400 invalid DTO/filter/UUID, 401 missing/expired/revoked credentials, 403 insufficient live grants/unsupported staff role, 404 missing or private resource, 409 duplicate slug/SKU/order/state, 413 upload size, 415 unsupported image, 429 auth rate limit, 503 storage unavailable. No secrets/Prisma details in errors.

## Staff recovery (GO 1)

Backend `POST /admin/auth/forgot-password` accepts `StaffRecoveryRequest` and
returns HTTP 202 `StaffRecoveryAccepted` (`accepted: true`) for eligible and
unknown accounts. Backend `POST /admin/auth/reset-password` accepts
`StaffPasswordResetRequest` and returns HTTP 200 `StaffPasswordResetResult`
(`reset: true`). Invalid/expired/reused tokens return 401; throttling returns 429.
The request endpoint never returns the reset token or an account-existence flag.
The existing delivery adapter owns sending the recovery link.

Admin exposes these through same-origin `POST /api/auth/forgot-password` and
`POST /api/auth/reset-password` BFF routes. Both require JSON and an exact allowed
Origin; responses are no-store and contain only the success flag or a safe error.
The BFF maps invalid confirmation to 400, preserves 429, and reports unavailable
delivery/upstream as 503. It never creates an authenticated session from a reset.
Staff sign in normally after a confirmed update. Browser token persistence is
prohibited. Production delivery and access-log query redaction need GO 2 proof.

Catalogue list query `page` and `limit` are OpenAPI integers, matching the existing
DTO validation; list response metadata is integer-valued. Live cart media uses
the same public media projection as catalogue, including READY processing state,
public product eligibility, backed local image keys, and published owned
Cloudinary identities. Historical order/receipt snapshots remain independent.

## Public access

| Method | Endpoint | Request | Response |
| --- | --- | --- | --- |
| GET | /catalogue/products | ProductQuery | Page<PublicProduct> |
| GET | /catalogue/products/:slug | slug | PublicProduct |
| GET | /catalogue/categories | none | Category public fields (id/name/slug/description/parentId)[] |

No authentication. page=1, limit=20, bounds page 1..1000000 / limit 1..100. Optional search <=200 characters, categoryId UUID, metalCategory and fulfilmentType existing enums. sort newest/name_asc/name_desc with stable ID tiebreaker; default newest. Search names/slugs and SKU using existing conventions. No price sorting promised.

Eligibility requires ACTIVE product, ACTIVE category and active default variant. Inactive variants are excluded. DRAFT/ARCHIVED detail returns 404. Unavailable stock or pricing does not unpublish a product. Public price has only status/currency/unitPrice/message: inspection uses null and `Price confirmation is required.`, without internal reasons/configuration/breakdown. Availability is computed from existing inventory quantityOnHand minus quantityReserved: ready-to-ship products use IN_STOCK/OUT_OF_STOCK; MADE_TO_ORDER and zero-stock BOTH expose MADE_TO_ORDER as fulfilment capability, without capacity/date promise. Fulfilment never fabricates a lead time. Public options are supported existing option/value selections.

## Inventory overview (read only)

`GET /admin/inventory` returns `Page<InventoryOverviewItem>`; `GET /admin/inventory/variants/:variantId` returns one item by variant UUID. Both require a live ADMIN-domain bearer session, an approved role and `inventory.read`, and return `Cache-Control: no-store`. These Milestone 6A contracts remain unchanged; Milestone 6B adds the separate routes below.

List query: `page=1` (1..1000000), `limit=20` (1..100), optional trimmed `search` (maximum 200 characters; case-insensitive SKU/product name/slug), product `status` (DRAFT/ACTIVE/ARCHIVED), `fulfilmentType` (READY_TO_SHIP/MADE_TO_ORDER/BOTH), variant `isActive` (explicit true/false), and `stockStatus` (IN_STOCK/OUT_OF_STOCK/NOT_INITIALIZED/NOT_TRACKED). All filters combine with AND. Defaults include all statuses and active/inactive variants. Ordering is SKU ascending then variant UUID ascending. Filtering precedes pagination; total counts matching variants. Out-of-range pages return an empty items array with the matching total.

Each item contains `product:{id,name,slug,status,fulfilmentType}`, `variant:{id,sku,isActive}`, `inventory:{id,variantId,quantityOnHand,quantityReserved,availableQuantity}|null` and `stockStatus`. Inventory balances use the existing InventoryService calculation. MADE_TO_ORDER is NOT_TRACKED with a null balance; a stock-capable variant without a balance is NOT_INITIALIZED. Tracked stock is IN_STOCK when available quantity is positive, otherwise OUT_OF_STOCK. Product publication and variant activity do not alter physical stock status. BOTH with zero ready stock is OUT_OF_STOCK here while the existing public catalogue can report MADE_TO_ORDER capability.

Detail returns 404 for an absent variant, but 200 with null inventory for a variant without a balance. Invalid UUID/query/unsupported fields return 400; missing/expired/revoked credentials 401; insufficient permission, unsupported role or wrong authentication domain 403. Existing Nest error envelopes apply. Reads never initialize inventory, expire/release reservations or create movements. Expired-but-not-yet-processed reservations remain included in persisted reserved balances.

Admin uses the existing same-origin BFF at `/api/backend/admin/inventory` and `/api/backend/admin/inventory/variants/:variantId`; only GET is allowed for these paths. Public catalogue contracts are unchanged, and no staff balances or reservation references are added to public responses. Storefront refreshes its existing product route on variant selection or explicit refresh, preserving eligible selection. Availability is a response snapshot, not a real-time capacity or delivery promise.

## Milestone 6B stock adjustments and movement history

`POST /admin/inventory/variants/:variantId/adjustments` requires live `inventory.read` and `inventory.adjust` grants on an approved ADMIN or SUPER_ADMIN session. JSON body: `{operation:"ADD"|"DEDUCT",quantity:number,reason:string}`. Quantity must be a JSON integer from 1 through 2147483647; numeric strings and booleans are rejected. Reason is trimmed and must contain 1..1000 characters. Unknown properties, including actor, movement type, references and balances, are rejected. The actor comes exclusively from the authenticated principal.

Success returns HTTP 200 with `InventoryBalance:{id,variantId,quantityOnHand,quantityReserved,availableQuantity}`. First positive ADD initializes inventory atomically and records ADJUSTMENT_IN; DEDUCT records ADJUSTMENT_OUT and can only use on-hand minus reserved. MADE_TO_ORDER returns 400; BOTH and READY_TO_SHIP remain eligible regardless of publication/activity. Invalid input returns 400, missing variants 404, and uninitialized deductions, insufficient availability or resulting-balance overflow 409. Existing stock transactions, row locks and immutable movement constraints remain in force. There is no zero-stock initialization action or absolute set-balance operation.

`GET /admin/inventory/variants/:variantId/movements` requires `inventory.read`. Query: page=1 (1..1000000), limit=20 (1..100), optional movementType from STOCK_IN/STOCK_OUT/ADJUSTMENT_IN/ADJUSTMENT_OUT/SALE/RESERVATION/RESERVATION_RELEASE. Returns `Page<InventoryMovement>` ordered by createdAt descending then UUID descending, with a consistent page/count snapshot. A valid variant without inventory returns an empty page without initialization; missing variants return 404.

Each movement contains id, inventoryId, movementType, quantity, quantityBefore, quantityAfter, nullable reason/referenceType/referenceId/actorStaffId, createdAt (ISO timestamp), and balanceType. RESERVATION and RESERVATION_RELEASE use RESERVED snapshots; every other type uses ON_HAND. Quantity is always positive. Reservation consumption produces both a reserved release and a physical SALE. Null actor means attribution was not recorded; it does not establish a system action. Equal timestamps use UUID as a display tiebreaker, not a causal sequence.

Both routes use `Cache-Control: no-store`. The Admin BFF permits exactly POST adjustments and GET movements in addition to existing reads. It forwards each adjustment once; there is no automatic retry or durable request deduplication. After an uncertain network/server outcome, refresh inventory/history before deciding whether another adjustment is needed. Offset pages may shift under concurrent writes. Expired ACTIVE holds remain reserved until the existing expiry transaction releases them. Public catalogue, cart and checkout observe committed stock on subsequent requests; this milestone does not alter payment or order lifecycle.

## Protected catalogue endpoints

All require a live ADMIN-domain bearer session and an approved staff role. Permissions are additive; own-role pricing grants remain enforced.

| Method | Endpoint | Required permission | Request -> Response |
| --- | --- | --- | --- |
| GET | /admin/catalogue/products | catalogue.read | existing page/limit/search/categoryId/status/metalCategory/fulfilmentType -> Page<AdminProduct> |
| GET | /admin/catalogue/products/:id | catalogue.read | UUID -> AdminProductDetail (pricing omitted without pricing.read) |
| POST | /admin/catalogue/products | catalogue.create + own-role pricing.update | ProductInput -> AdminProductDetail |
| PATCH | /admin/catalogue/products/:id | catalogue.update (+ own-role pricing.update for metalCategory) | ProductUpdate -> AdminProduct |
| POST | /admin/catalogue/products/:id/archive | catalogue.archive | empty -> AdminProduct |
| GET | /admin/catalogue/categories | catalogue.read | none -> Category[] |
| GET | /admin/catalogue/categories/:id | catalogue.read | UUID -> Category |
| POST/PATCH | /admin/catalogue/categories[/:id] | catalogue.create/update | CategoryInput/Partial<CategoryInput> -> Category |
| GET | /admin/catalogue/products/:productId/variants | catalogue.read | UUID -> AdminVariant[] |
| POST | /admin/catalogue/products/:productId/variants | catalogue.update + own-role pricing.update | VariantInput -> AdminVariant |
| PATCH | /admin/catalogue/products/:productId/variants/:id | catalogue.update (+ own-role pricing.update for weight/unit) | VariantUpdate -> AdminVariant |
| GET | /admin/catalogue/products/:productId/media | catalogue.read | UUID -> Media[] |
| POST | /admin/catalogue/products/:productId/media/upload | catalogue.media.manage | multipart file + altText + displayOrder + isPrimary -> Media |
| PATCH | /admin/catalogue/products/:productId/media/:id | catalogue.media.manage | altText?/displayOrder?/isPrimary? -> Media |
| DELETE | /admin/catalogue/products/:productId/media/:id | catalogue.media.manage | UUID -> {id} |
| POST | /admin/catalogue/media/reconcile | catalogue.media.manage | empty -> {removed:number} |

Product creation defaults DRAFT. Initial variant must be active/default, positive weight, globally unique SKU. FIXED needs positive fixedSellingPrice; DYNAMIC omits it. Product-wide making rule is required. Archive preserves history/relations. Category hierarchy cannot cycle; inactive categories cannot receive products; categories with active children/non-archived products cannot deactivate. Option selection IDs must belong to the same product, at most one per option. Primary image/order uniqueness and audits remain transactional.

Multipart upload is one `file` (JPEG/PNG/WebP) up to 5 MiB, altText required <=500, displayOrder integer >=0, isPrimary `true`/`false`. Validated decoded content and declared MIME must match. Filename is ignored. Server generates key. Media URLs remain relative `/media/<generated-key>.<format>`; bytes served by backend `/media/:filename` subject to product visibility (or permitted staff access). Existing metadata-only creation POST is deprecated and returns 400 directing clients to upload; clients cannot prove ownership of stored bytes using a URL. PATCH metadata remains supported. Invalid/duplicate order uploads must clean newly stored bytes. Existing metadata is not proof of file existence. Physical deletion occurs after metadata commit; a failed physical deletion produces an inaccessible orphan and a logged cleanup retry. Reconcile retries unreferenced generated files older than 24 hours. No distributed filesystem/database atomicity is claimed.

For a deployment provider, use a private S3-compatible bucket behind this image access boundary, with generated keys and lifecycle/backup policies. AWS documents object storage and private access controls in its [S3 guide](https://docs.aws.amazon.com/AmazonS3/latest/userguide/). This is an architectural recommendation; no bucket, paid resource, credentials or remote provider adapter is provisioned by this milestone. The implemented local adapter requires durable shared storage and server-controlled paths.

## Pricing and rates

Base `/admin/pricing/products/:productId/variants/:variantId`. GET configuration -> PricingConfiguration, PUT ConfigurePricingInput -> PricingConfiguration, GET /preview -> PricingPreview. Read requires own-role pricing.read; mutations own-role pricing.update, SUPER_ADMIN/ADMIN in both cases. Making charges affect every sibling variant and UI must say so. Existing component and stone routes are retained unchanged; see their complete DTO/OpenAPI definitions. No formula/tax/wastage policy changes.

`GET /admin/metal-rates/current` -> CurrentMetalRates. `GET /admin/metal-rates` -> Page<MetalRate>, with existing pagination/category/unit/effective/recorded range filters. `POST /admin/metal-rates` MetalRateInput -> MetalRate requires pricing.metal_rates.manage. Historical entries immutable, INR only, explicit timestamp timezone required. Read requires pricing.read.

## H-01/H-02 cart and checkout response boundary

Guest routes are `POST /carts/guest`, `GET /cart`, `POST /cart/items`, `PATCH /cart/items/:itemId`, `DELETE /cart/items/:itemId` and `DELETE /cart/items`. Customer equivalents use `/customer/cart` and its `/items` routes with authenticated ownership. Every populated response uses the same cart projection. Subtotal is the existing summary; no separate summary API exists. Checkout uses `POST /checkout/preview` and `/checkout/confirm`, or `/customer/checkout/preview` and `/customer/checkout/confirm`.

Existing cart lines remain present when a product becomes DRAFT/ARCHIVED, its category becomes inactive, or its variant becomes inactive. Such lines retain itemId, variantId and quantity; product, variant, fulfilmentType and lineTotal are null. Pricing is `{status:"UNAVAILABLE",currency:"INR",unitPrice:null}` and availability is `{status:"UNAVAILABLE",stockCheckApplied:false,availableQuantity:null}`. No current content, image, options, stock or price is projected. This documents nullable unavailable lines; no automatic removal or new eligibility rule is introduced. Cart subtotal and checkout totals remain null when pricing is incomplete. Existing add/quantity validation rejects withdrawn variants. Checkout returns existing PRODUCT_UNAVAILABLE/VARIANT_UNAVAILABLE blockers and rejects confirmation with 409.

Eligible lines use the catalogue price allowlist: status/currency/unitPrice and an optional generic inspection message. Pricing reasons, breakdowns, configuration, rate identifiers and component calculations are internal. Quantities, lineTotal, subtotal and checkout total retain existing precision/calculation. `PRICE_CHANGED.latestPricing` has the same sanitized preview contract. Confirmation responses retain customer-facing historical order snapshots and totals, without pricingBreakdown; internal persisted snapshots still retain the complete engine breakdown. Cart and checkout evaluate publication and pricing within a repeatable-read snapshot.

## H-03 shared making-charge concurrency precondition

Configuration GET exposes `makingChargeVersion`, an opaque token for the product-wide rule, including when no rule exists. `PUT .../making-charges` requires `expectedMakingChargeVersion` with method/chargeValue. Combined configuration PUT also requires it whenever makingChargeRule is supplied. Missing/malformed tokens return 400. Stale tokens return 409 with code `MAKING_CHARGE_CONFLICT` and a message directing the editor to refresh and review. Comparison and writes use the existing transaction locks; the token is never persisted as configuration. Variant-only saves omit the shared rule and do not require its token. Initial product creation is unchanged.

Admin makes shared-rule saves explicit and refreshes all open sibling configurations/previews after success or a conflict. A variant-only save cannot overwrite shared settings. Authorized Admin previews retain full engine output. No pricing formula, precision, role or database schema is changed.

## Authentication and browser boundary

Backend POST `/admin/auth/login` {email,password} and `/admin/auth/refresh` {refreshToken} -> TokenPair. GET `/admin/auth/me` -> StaffProfile. POST `/admin/auth/logout` -> 204. Existing revocation/password endpoints are unchanged. Tokens remain behind the same-origin Next BFF; browser-visible response must exclude TokenPair. Only HttpOnly SameSite cookies, Secure in production; mutating BFF requests require configured matching Origin. Credentials and authenticated responses use no-store. Concurrent refresh must be serialized to prevent rotated-token reuse. Frontend auth implementation is domain-parameterized for reuse with existing customer auth APIs; no separate localStorage token system.

Unsupported legacy roles are retained in storage for history, not seeded as active roles or newly assignable. No auto-promotion. ADMIN retains existing operational grants; access management remains SUPER_ADMIN authority subject to existing live grants and last-super safeguards.

## Milestone 6C.1 cart and checkout contracts

All paths below are relative to `/api/v1`. Guest ownership uses `X-Cart-Token`; customer ownership uses a live CUSTOMER-domain bearer session. Public cart/item IDs alone never authorize access. Guest tokens are 256-bit Backend-generated secrets, stored only as SHA-256 hashes in PostgreSQL. A Storefront server adapter must keep the raw token in an HttpOnly SameSite cookie (Secure in production), remove it from browser response bodies, validate mutation origins, and forward it only to the Backend header. Do not place it in browser storage, URLs, HTML or logs.

| Guest method/path | Customer equivalent | Body | Success |
| --- | --- | --- | --- |
| POST /carts/guest | POST /customer/cart | none | 201 `{guestToken,cart}` for guest; 201 cart for customer |
| GET /cart | GET /customer/cart | none | 200 cart |
| POST /cart/items | POST /customer/cart/items | `{variantId,quantity}` | 200 cart |
| PATCH /cart/items/:itemId | PATCH /customer/cart/items/:itemId | `{quantity}` | 200 cart |
| DELETE /cart/items/:itemId | DELETE /customer/cart/items/:itemId | none | 200 cart |
| DELETE /cart/items | DELETE /customer/cart/items | none | 200 cart |

`variantId` is the catalogue variant UUID; `itemId` is the line's public UUID. Quantity is a positive safe integer, bounded by `maxItemQuantity` in every cart response (configured `CART_MAX_ITEM_QUANTITY`, default 10). Duplicate addition increments the existing line and validates the combined quantity. PATCH replaces quantity. Zero is invalid; removal uses DELETE. DTO validation retains existing implicit conversion and forbids unsupported fields, including frontend prices/totals.

Cart success includes `cartId`, `expiresAt`, `currency`, `items`, `maxItemQuantity`, `subtotal`, `pricingComplete`, `validForCheckoutHandoff`. All money is an authoritative decimal string or null; see H-01/H-02 for line shapes, redaction and pricing privacy. Empty subtotal is `"0.00"`. Insufficient stock retains requested quantity and current priced totals but prevents handoff. Inspection-required additions remain permitted with null line totals/subtotal and handoff false.

Domain errors retain Nest's existing `{statusCode,error,message}` fields and add `code`. Codes are `CART_NOT_FOUND` (404; deliberately includes missing/malformed/expired token and checked-out cart), `CART_ITEM_NOT_FOUND` (404), `VARIANT_UNAVAILABLE` (404), `INVALID_REQUEST` (400), `INVALID_QUANTITY` (400), `QUANTITY_LIMIT_EXCEEDED` (400), `INSUFFICIENT_STOCK` (409), `CART_ALREADY_CHECKED_OUT` (409) and `CART_CONFLICT` (409). DTO errors retain message arrays. Invalid item/variant UUIDs use `INVALID_REQUEST`. Customer auth failures retain existing 401/403 semantics.

Guest and customer cart success responses explicitly use `Cache-Control: no-store`. Cart reads revalidate ACTIVE status and expiry inside their repeatable-read response snapshot. Mutations hold the cart lock, apply changes and build the repriced response in one repeatable-read transaction; projection failure rolls back line and TTL changes. Only database serialization/deadlock failures known to have aborted the transaction are retried (at most three attempts); network/unknown outcomes are never automatically replayed. Clients must reconcile with GET before retrying an uncertain additive POST.

Cart operations never change on-hand/reserved stock, create reservations or record inventory movements. READY_TO_SHIP and BOTH require current on-hand minus reserved stock; absent inventory means zero availability. BOTH does not fall back to made-to-order checkout, even when the catalogue describes that capability. MADE_TO_ORDER skips physical-stock validation/reservations. Checkout revalidates all availability and pricing independently.

TTL rules remain unchanged: default 30 days; reads do not renew. Guest add/remove and changed-quantity updates renew; guest no-op update and empty clear do not. Customer update/clear renew as before. POST customer/cart can renew an expired ACTIVE customer cart, preserving its lines when cleanup has not removed it. Expired ACTIVE carts are cleaned in bounded locked batches; items are deleted before their still-existing parent to satisfy the existing immutability trigger. CHECKED_OUT history remains immutable and is excluded from TTL cleanup.

Checkout preview is POST `/checkout/preview` or `/customer/checkout/preview`, with the corresponding ownership header. Request: `{fulfilmentMethod,contact,deliveryAddress?}`. Fulfilment is SHOWROOM_PICKUP or HOME_DELIVERY. Contact requires recipientName (max 200) and phone (max 32; normalized E.164); optional email is max 320 and valid email. Contact must be a defined object, not an array/null. Optional strings must be omitted rather than null. HOME_DELIVERY requires an address object; pickup forbids supplying one. Required address fields are addressLine1 (max 200), locality/city/state (max 120), postalCode (max 20), countryCode (two-letter normalized code). Optional addressLine2/landmark (max 200) and district (max 120) may be omitted. Required text is nonblank after service normalization.

Preview returns normalized fulfilment/contact/address, cartId, currency, items (current price, line total, availability and per-line errors), subtotal/total, pricingComplete, canConfirm, errors and priceAcknowledgement `{token,expiresAt}`. Optional output fields email/addressLine2/landmark/district become null when absent. Subtotal/total are null when pricing is incomplete; current total equals subtotal. Unavailable/inspection/shortage lines normally return 200 with blockers and canConfirm false; empty cart returns 409 CART_EMPTY. Preview stores a short-lived acknowledgement but creates no order, reservation or stock movement. Both checkout variants use no-store.

Confirmation endpoints `/checkout/confirm` and `/customer/checkout/confirm` remain unchanged and are not exposed by the 6C Storefront. They require the preview token in `priceAcknowledgementToken` and a UUIDv4 `Idempotency-Key` header. They return the complete public order confirmation snapshot or 409 PRICE_CHANGED with `latestPricing`. Fresh validation, atomic order/reservation creation, rollback and idempotent retry semantics remain intact. Acknowledgements and unpaid order/reservation expiry default to 15 minutes.

Checkout errors use `{code,message}`, not the cart error envelope. Codes include CART_NOT_FOUND (404); INVALID_CONTACT/INVALID_ADDRESS/INVALID_FULFILMENT/INVALID_IDEMPOTENCY_KEY (400); and CART_EMPTY, CART_ALREADY_CHECKED_OUT, PRODUCT_UNAVAILABLE, VARIANT_UNAVAILABLE, INSUFFICIENT_STOCK, PRICE_REQUIRES_INSPECTION, INVALID_PRICE_ACKNOWLEDGEMENT, PRICE_CHANGED, IDEMPOTENCY_CONFLICT, CHECKOUT_CONFLICT (409). Existing DTO filter fallback codes remain unchanged.

Canonical TypeScript now includes cart request/creation/error types and complete checkout request, normalized preview, error and order-confirmation types. `scripts/sync-contracts.mjs` distributes identical copies to Admin/Storefront. `scripts/export-openapi.mjs` exports explicit cart/checkout schemas alongside existing catalogue/pricing/inventory schemas without loading production configuration or accessing PostgreSQL.

## Milestone 6D.1 order reads

All paths are relative to `/api/v1`. These routes are GET-only and use public order UUIDs. They do not create orders, recalculate prices, change status, initialize inventory, expire orders or release/consume reservations. Reads use a consistent PostgreSQL read-only RepeatableRead transaction. Successful, invalid, not-found and denied responses use `Cache-Control: no-store`.

| Method/path | Authorization | Response |
| --- | --- | --- |
| GET /admin/orders | Live approved staff session and `orders.read` | `Page<OrderListItem>` |
| GET /admin/orders/:orderId | Live approved staff session and `orders.read` | `AdminOrderDetail` |
| GET /orders/:orderId | Original guest-cart secret in `X-Cart-Token` | `PublicOrderConfirmation` |

List query: `page` (default 1, positive integer up to 2147483647), `limit` (default 20, 1–100), `orderStatus` (existing order enum), `orderId` (exact public UUID), `createdFrom` (inclusive) and `createdTo` (exclusive). Dates require ISO timestamps with an explicit `Z` or timezone offset; from must precede to. Unknown fields and invalid queries return 400. Ordering is createdAt descending then internal order ID descending; the tie-breaker is never returned. Count and page use the same transaction snapshot. Staff detail returns 400 for malformed UUIDs, 404 for absent public references, 401 for absent/invalid sessions and 403 for invalid staff domains/roles or missing permission.

List rows contain only public reference, createdAt, recipientName, currency, total, fulfilmentMethod, orderStatus, paymentStatus, expiresAt, reservationExpiresAt and reservationSummary. Detail uses the stored confirmation snapshot plus per-line reservation `{status,quantity,expiresAt,releasedAt}` or null and the summary. Money/weight are decimal strings and times are UTC ISO strings. No internal order/item/catalogue/customer/reservation IDs, hashes, idempotency data, acknowledgement secrets or private pricing breakdowns are exposed.

Reservation summary counts order lines/reservations, not units: trackedItemCount, activeCount, releasedCount, consumedCount, expiredCount and missingCount. Its status is NOT_REQUIRED (no stock-tracked lines/reservations), the single actual state ACTIVE/RELEASED/CONSUMED/EXPIRED, MISSING (stock-tracked line without a reservation), or MIXED. A mixed stock/made-to-order order reports its actual stock reservations without treating made-to-order lines as missing. An overdue ACTIVE reservation remains ACTIVE until the existing expiry lifecycle processes it. Deadlines remain separately visible.

Guest lookup joins the requested order to its owning guest cart's token hash. A public or internal UUID, staff bearer token, another guest's credential, contact details or an idempotency key cannot authorize a receipt. Missing/malformed references, absent/invalid/wrong guest credentials, customer-owned orders and absent orders receive the same 404 `{message:"Order was not found",error:"Not Found",statusCode:404}`. The original credential can read checked-out/expired order history; this does not renew cart/order/reservation deadlines. Storefront durable recovery and its explicitly configured retention period are later increments, not implemented by this API. Never expose guest credentials in browser JavaScript, URLs or logs.

No cancellation, payment, status update or fulfilment action is exposed. Existing HOME_DELIVERY historical snapshots remain readable; their presence is not approval to offer delivery in the 6D customer journey.
