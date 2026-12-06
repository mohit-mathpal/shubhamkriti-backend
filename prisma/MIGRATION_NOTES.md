# Database migration notes

## Status and atomicity

`20261103000000_catalogue_pricing` is a prepared initial migration. The task
owner states that it has not been applied to Neon, and the migration itself was
already labelled as unapplied. This checkout has no Git metadata or local
database migration ledger with which to independently prove remote status, and
the verification for this task must not connect to production Neon. Confirm the
target database's `_prisma_migrations` ledger through the approved deployment
process immediately before any future deployment. Once applied anywhere that
must be retained, do not edit this migration; create a new migration.

The SQL is wrapped in an explicit `BEGIN`/`COMMIT`. All statements used by the
migration are PostgreSQL-transaction-safe (there are no concurrent index builds
or enum value additions), so an error or connection loss before `COMMIT` rolls
back every object in the migration. `CREATE SCHEMA IF NOT EXISTS public` is the
single intentional conditional operation because a normal PostgreSQL database
already has that schema; the catalogue objects themselves are deterministic and
must fail on unexpected pre-existing objects.

## Database-only guarantees

Prisma models the composite relations used for variant selections. The copied
`productId` and `optionId` columns are intentional FK components, not additional
business relationships:

- `(variantId, productId)` must identify one variant.
- `(optionValueId, optionId, productId)` must identify one value in one option
  for that same product.
- `(variantId, optionId)` is unique, so a variant can select at most one value
  for an option and cannot duplicate a selection.

PostgreSQL-only expression indexes enforce case-insensitive option-name and
option-value uniqueness inside their parent scopes. `BEFORE` triggers store
both strings after trimming leading and trailing whitespace; checks reject an
empty normalized string. These expression indexes, partial unique indexes,
check constraints, deferred constraint triggers, append-only triggers, deletion
guard, and TRUNCATE guards cannot be represented completely in Prisma schema
syntax and must be preserved when reviewing future generated SQL.

The launch currency is INR. Currency columns remain ISO-style `CHAR(3)` fields
so a future migration can add currencies, but current checks accept only `INR`.
There is no currency conversion. A percentage making-charge `chargeValue` uses
percentage points: `10` means 10%, not 0.10. Percentage values are inclusive
from 0 through 100. Fixed and per-gram making charges may be zero, price
components may be zero, and fixed selling prices, net metal weights, metal
rates, and rate basis weights must be greater than zero.

## Product retention and default switching

Products are archived by updating `Product.status` to `ARCHIVED`; an update
trigger records every status transition in `ProductStatusHistory`. Product
deletion is rejected, history rows use a restrictive FK, and history is
append-only. Other product-owned relations retain cascade actions solely for a
future explicitly authorized purge workflow; the product deletion trigger
prevents those cascades during ordinary operation. No purge workflow is part of
this migration.

The partial unique index permits at most one default variant. Change a default
inside one transaction in this exact order:

1. Begin a transaction.
2. Clear `isDefault` on the existing default.
3. Set `isDefault` on the new default.
4. Commit both updates together.

The deferred completeness trigger rejects the transaction if it commits with
no default, while the partial unique index rejects two defaults immediately.

## Required privileges

Use a dedicated migration owner and a separate non-owner runtime role. The
runtime role must not be a superuser, own these objects, have role membership in
the owner, or have schema/table DDL privileges. In particular:

- Do not grant `TRUNCATE` on `Product`, `ProductVariant`,
  `ProductMakingChargeRule`, `VariantPricing`, `ProductStatusHistory`, or
  `MetalRate` to the runtime role (and revoke accidental grants from `PUBLIC`).
- Do not grant `DELETE` on `Product`.
- Grant `MetalRate` only the required `SELECT` and `INSERT` privileges; do not
  grant `UPDATE`, `DELETE`, or `TRUNCATE`.
- Do not grant `UPDATE`, `DELETE`, or `TRUNCATE` on `ProductStatusHistory`.
- Grant only the remaining table/sequence privileges used by application
  operations. Recheck grants after every migration.

Triggers are defense in depth, not an authorization boundary against privileged
database actors. A table owner can disable or drop ordinary user triggers and
alter constraints. A superuser can do the same and can use privileged settings
that suppress trigger firing. Compromising the migration owner therefore
bypasses these protections; ownership separation and least-privilege grants are
mandatory.

## Recovery and rollback order

If the migration fails before `COMMIT`, let PostgreSQL roll it back and preserve
the failure output. Do not delete a guessed subset of objects and do not mark
the migration successful. Correct the migration only while it is confirmed
unapplied, recreate the disposable test database, and run it from empty again.

If this prepared migration is accidentally committed to an isolated disposable
database, the preferred recovery is to drop that database. A manual down
operation is intentionally not shipped because production purge/rollback is not
authorized. If an explicitly approved future recovery must remove the objects,
dependency order is:

1. Stop writers and revoke application access.
2. Drop constraint, row, immutability, deletion, normalization, history, and
   TRUNCATE triggers.
3. Drop the trigger functions, then assertion/helper functions.
4. Drop child foreign keys, checks, expression/partial indexes, and other
   constraints from child tables toward parents.
5. Drop tables from leaves to roots (for example diamond/stone and selection/
   option children before variants/options/products, then category and rates).
6. Drop the migration's enum types only after every dependent table is gone.
7. Reconcile the Prisma migration ledger only through an approved Prisma
   recovery procedure; never edit `_prisma_migrations` ad hoc.

## Isolated integration tests

The integration suite requires `TEST_POSTGRES_ADMIN_URL` and refuses any host
other than loopback. It creates a random `shubhamkriti_catalogue_test_*`
database, applies the migration, runs the tests, and drops the database with
`FORCE` in cleanup. It never reads `DATABASE_URL` or `DIRECT_URL`.

Example for a local disposable PostgreSQL server:

```powershell
$env:TEST_POSTGRES_ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/postgres'
pnpm test:integration:db
```

Never point this variable at Neon or any shared/persistent PostgreSQL host.

## Customers and addresses migration

`20261103020000_customers_addresses` is a separate prepared migration and must
run after the catalogue/pricing and inventory migrations. It is wrapped in one
explicit PostgreSQL transaction and has not been applied to Neon.

`Customer` is a persistent profile, not a checkout requirement or an
authentication record. `email` and `phone` are independently nullable, and a
named customer may have neither. Both values are indexed for lookup but are
deliberately not unique: shared household contact details must not cause account
merging or block separate profiles. Application writes trim and lowercase
email addresses and store explicitly international phone numbers in E.164 form.
The database checks that stored values are already normalized. No password,
OTP, token, payment-card, or session data belongs in these tables.

Each `CustomerAddress` is owned by exactly one customer. Saved recipient name
and phone are independent from profile data. Ordinary removal sets `isActive`
to false and also clears `isDefault`; physical deletion is not exposed by the
domain service. Address corrections update the saved address, while future
orders must copy immutable contact, shipping, and billing snapshots instead of
depending on this mutable row.

The partial unique index
`CustomerAddress_one_default_per_customer_uidx` permits at most one default
address per customer. A check prevents an inactive default. A customer may
validly have zero addresses or zero defaults. The service locks the owning
customer row, clears the old default, and sets the selected active owned address
inside one transaction. The customer-row lock serializes switching even when no
default currently exists; the partial index remains the final database guard.
Do not set defaults with unrelated standalone updates.

Hard customer deletion is intentionally not an ordinary service operation. If
an explicitly authorized future erasure workflow deletes a `Customer`, its
mutable saved addresses cascade. Future order snapshots must remain independent
and may require retention or anonymization under the policy applicable at that
time. This phase does not define that legal policy.

Guest checkout creates neither a `Customer` nor a `GuestCustomer`. A future
`Order` will use nullable `customerId` plus customer-name, email, phone,
fulfilment, shipping-address, and any billing-address snapshots. Registered
checkout may populate the optional relation and still writes the same snapshots;
guest checkout leaves the relation null. No order model is introduced here.

PostgreSQL-only additions in this migration are the normalized-value checks,
E.164 checks, verification/contact consistency checks, nonblank address checks,
two-letter uppercase country-code check, active-default check, and partial
unique default-address index. Prisma schema syntax does not fully represent
these objects, so preserve them during future migration review.

The customer integration suite follows the same loopback-only disposable
database policy as the earlier suites. It applies all three prepared migrations
in order and refuses Neon or any non-loopback host.

## Inventory migration

`20261103010000_inventory_management` is a separate prepared migration for
global, variant-level inventory. It has not been applied to Neon. It depends on
the catalogue migration and must be deployed after it. Like the initial
migration, it is wrapped in one explicit PostgreSQL transaction.

Each `ProductVariant` can have at most one `Inventory` balance. Inventory is
per variant, not per location. `availableQuantity` is deliberately not stored;
it is always derived as `quantityOnHand - quantityReserved`. Database checks
require both stored quantities to be non-negative and prevent reserved stock
from exceeding on-hand stock. Only variants belonging to `READY_TO_SHIP` or
`BOTH` products may have inventory. A product with an existing balance cannot
be changed to `MADE_TO_ORDER`.

`InventoryMovement` is append-only and protected against update, delete, and
truncate. Movement quantities are always positive. `quantityBefore` and
`quantityAfter` describe the affected balance:

- `RESERVATION` and `RESERVATION_RELEASE` describe `quantityReserved` changes.
- `STOCK_IN`, `STOCK_OUT`, `ADJUSTMENT_IN`, `ADJUSTMENT_OUT`, and `SALE`
  describe `quantityOnHand` changes.

Reservation consumption therefore writes two audit rows in the same
transaction: `RESERVATION_RELEASE` for the reserved-balance decrease and
`SALE` for the physical on-hand decrease. The reservation's terminal
`CONSUMED` status distinguishes consumption from abandonment. Movement
direction checks and a snapshot trigger require each inserted after-value to
match the current affected balance. A deferred constraint trigger also rejects
any changed on-hand or reserved balance unless the same database transaction
wrote a movement with matching before/after values. This protects the audit
trail even if direct SQL or a Prisma delegate bypasses the domain service.

Reservations are inserted only as `ACTIVE` with a future expiry and may make
exactly one terminal transition to `RELEASED`, `CONSUMED`, or `EXPIRED`.
Identity, quantity, reference, and expiry are immutable after creation.
Consumption after database time has reached the expiry is rejected. Released
and expired reservations retain their original expiry and record
`releasedAt`; consumed reservations keep `releasedAt` null because they were
fulfilled rather than released.

The inventory domain service executes every workflow in an interactive Prisma
transaction. It takes a PostgreSQL `FOR UPDATE` lock on the inventory balance
before checking availability and changing stock. Release and consumption also
lock the reservation before locking its inventory row. This serializes
contending reservations for the same variant and prevents two checkouts from
claiming the final unit. Expiry decisions used during terminal transitions are
computed by PostgreSQL so the database clock is authoritative.

The integration suite applies both prepared migrations to random loopback-only
disposable databases. It includes two simultaneous reservations for the final
unit and requires exactly one to succeed. It also verifies transaction rollback
after a deliberately failed movement insert. Never use a Neon or other shared
URL for `TEST_POSTGRES_ADMIN_URL`.

## Inventory reservation expiry migration and worker

`20261103030000_inventory_reservation_expiry` is a new, separately atomic
migration that must run after `20261103010000_inventory_management`. It has not
been applied to Neon. It does not change the reservation model, enum, lifecycle
trigger, balance constraints, or movement protections.

The migration adds
`InventoryReservation_active_expiresAt_id_idx`, a partial B-tree index on
`(expiresAt, id)` for rows whose status is `ACTIVE`. The existing
`(inventoryId, status, expiresAt)` index serves inventory-scoped access but
cannot efficiently drive global expiry discovery because `inventoryId` is its
leading column. Prisma schema syntax does not model this partial index, so it is
kept as reviewed PostgreSQL migration SQL and must be preserved in future
migration review.

The worker uses PostgreSQL `CURRENT_TIMESTAMP`, not the application clock, for
eligibility. This timestamp is stable for each reservation transaction and
matches the existing lifecycle trigger. Rows that become eligible after a
selection statement remain for a later attempt.

Each reservation attempt is one transaction. It selects the next eligible row
with `FOR UPDATE SKIP LOCKED`, then locks that reservation's inventory row.
Reservation locks always precede inventory locks, matching manual release and
consumption. Each expiry decreases only `quantityReserved`, transitions
`ACTIVE` to `EXPIRED`, records `releasedAt`, and inserts one
`RESERVATION_RELEASE` movement. The shared transaction-scoped release operation
preserves the existing movement quantity and metadata conventions. Every
reservation transaction has a finite 60-second timeout.

If an attempt fails, PostgreSQL rolls back only that reservation's status,
balance, and movement changes. The worker excludes its identifier from the
rest of the current scheduled run, so unrelated later reservations continue
and the failure is not retried without bound. The reservation remains `ACTIVE`
for a later scheduled invocation. Concurrent application instances safely skip
rows locked by another worker; terminal lifecycle enforcement and row locks
prevent double release and duplicate release movements.

The expiry integration suite requires PostgreSQL 18 and uses the same random,
loopback-only disposable database policy. It applies the catalogue, inventory,
and expiry migrations in order, and refuses Neon or any non-loopback host. This
checkout did not modify Neon.

## Cart migration

`20261104000000_cart` is a new, separately atomic migration and must run after
the catalogue, inventory, customer, and reservation-expiry migrations. It has
not been applied to Neon. It creates only `Cart` and `CartItem`; it does not
alter inventory balances, reservations, movements, or their lifecycle rules.

Every cart has an internal UUID, an independently generated public UUID, an
expiry, and exactly one owner. `Cart_exactly_one_owner_chk` requires precisely
one of `guestTokenHash` and `customerId`. Guest token hashes and customer IDs
are individually unique, so a token cannot identify multiple carts and one
customer cannot have multiple current cart rows. Customer ownership is retained
for a future authenticated adapter; no public endpoint accepts a customer ID in
this phase. Customer deletion cascades its ephemeral cart. Cart deletion
cascades items, while variant deletion remains restricted.

Guest tokens contain 256 random bits and use unpadded base64url encoding. The
raw token is returned only by cart initialization and is never persisted or
logged. The application validates its fixed format, hashes it with SHA-256, and
looks up the indexed `BYTEA` hash. Invalid, unknown, foreign, and expired tokens
have the same public not-found result.

`CartItem_cartId_variantId_key` prevents duplicate variants in one cart under
all writers. `CartItem_quantity_positive_chk` protects the database minimum;
the configured application maximum is enforced before writes. The public item
UUID is distinct from its internal primary key.

All cart mutations take `FOR UPDATE` on the owned, unexpired cart before reading
or changing items. This serializes add/add, update/update, and update/remove
races and gives cleanup a single lock boundary. Successful state changes extend
expiry from PostgreSQL `CURRENT_TIMESTAMP`; reads and no-op mutations do not.
Cleanup selects bounded, ordered batches of expired carts with `FOR UPDATE SKIP
LOCKED` and deletes them in the same transaction. It is idempotent, safe across
workers, and skips actively locked carts.

Cart reads calculate prices and availability from current source rows. No price
snapshot is stored. `READY_TO_SHIP` and `BOTH` read available inventory as
on-hand minus reserved; `MADE_TO_ORDER` bypasses stock checks. These are only
availability observations. No cart code calls reservation, movement, stock-in,
stock-out, or consumption operations.

The cart integration suite follows the same loopback-only disposable PostgreSQL
18 policy. It applies all five migrations in order and covers ownership checks,
uniqueness, expiry, bounded and multi-worker cleanup, mutation races, price
changes, stock revalidation, rollback, and proof that cart operations leave all
inventory quantities and audit/reservation row counts unchanged.

## Checkout and order creation migration

`20261104010000_checkout_order_creation` is a new, separately atomic migration
that must run after `20261104000000_cart`. It has not been applied to Neon. It
adds terminal cart state, minimal order/payment/fulfilment enums, historical
`Order` and `OrderItem` snapshots, and the optional one-to-one link from an
inventory reservation to its order item.

Orders use one cart and one idempotency key scoped to that cart. PostgreSQL
uniqueness prevents duplicate orders. Guest orders leave `customerId` null but
retain normalized contact and, for home delivery, independent address snapshot
columns. Pickup orders must have no delivery address. Current launch amounts are
INR, positive, and `total = subtotal`; taxes, shipping, and discounts are not
represented. Order item quantity, weight, and monetary checks protect snapshot
consistency. Product and variant foreign keys use `SET NULL` for an explicitly
authorized future purge, while snapshot text/JSON remains intact.

Cart state can move only from `ACTIVE` to `CHECKED_OUT`. Checked-out carts and
their items are immutable and are excluded from ephemeral cart cleanup. Order
commercial/fulfilment fields and order items are immutable. The database limits
order status movement to `AWAITING_PAYMENT` -> `CONFIRMED`, `CANCELLED`, or
`EXPIRED`, and `CONFIRMED` -> `CANCELLED`; cancelled and expired orders are
terminal. Checkout creates only `AWAITING_PAYMENT`/`UNPAID` orders.

An order reservation must identify an order item for the same variant, carry
the order public UUID as its reference, and share the order reservation expiry.
The existing reservation lifecycle remains authoritative. Its existing expiry
transaction fires a trigger that moves a linked awaiting-payment order to
`EXPIRED`; no scheduler or competing expiry path is added. Other active
reservations for the same order retain their normal bounded-worker processing.

Checkout calculates the reservation deadline from PostgreSQL time, locks the
cart, locks catalogue eligibility for final validation, and reserves inventory
in deterministic variant order. Pricing and all final reads use one
repeatable-read snapshot. PostgreSQL serialization failures are retried with a
new transaction, after which row-lock availability checks determine the winner.
All order, item, reservation, movement, and cart-state writes share the outer
transaction. The integration suite applies all six migrations to a random
loopback-only PostgreSQL 18 database and drops it with `FORCE` after the run.

## Checkout lifecycle hardening migration

`20261104020000_checkout_lifecycle_hardening` adds an immutable, non-null
`Order.expiresAt`, backfills prepared-database rows from their reservation
deadline (or creation plus the existing 15-minute default), and adds a partial
expiry-scan index for unpaid awaiting orders. New checkout code calculates the
deadline from PostgreSQL `CURRENT_TIMESTAMP` using
`CHECKOUT_RESERVATION_TTL_MINUTES`, including MADE_TO_ORDER-only orders.

Order expiry now owns the aggregate lifecycle. The old reservation-to-order
trigger is removed, and the standalone reservation worker excludes linked
reservations. The order worker locks in this order: one order; every active
linked reservation ordered by UUID; every affected inventory row ordered by
UUID. It then performs each reserved-balance update, reservation transition,
and movement insert before finally setting the order to `EXPIRED`. Payment or
confirmation code must lock the order before changing its state. This common
order-first boundary prevents an expiry/payment race, while reservation-first
manual operations complete without acquiring an order lock and therefore do
not invert the cycle. A failure rolls back the whole order attempt; later orders
continue and the failed order is retried by a future invocation.

`CheckoutPriceAcknowledgement` is ephemeral server-side state. The API returns
a random 256-bit base64url token, stores only its SHA-256 hash, and associates
it with the cart, a deterministic pricing snapshot hash, and a database-timed
expiry. The snapshot covers cart/item/product/variant identities and display
data, quantities, metal/weight/fulfilment data, exact decimal unit/line/totals,
and the complete pricing breakdown. Confirmation locks the cart, validates the
token for that cart with PostgreSQL time, recalculates pricing, and compares
hashes before any order or inventory write. A mismatch commits only a fresh
acknowledgement and returns `PRICE_CHANGED`; successful checkout deletes the
cart's acknowledgements in the same transaction.
