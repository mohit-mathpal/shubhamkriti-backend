# Wave 2 local and staging validation

## Local configuration

Backend requires `RAZORPAY_MODE=test`, `RAZORPAY_KEY_ID=rzp_test_...` and
`RAZORPAY_KEY_SECRET` in its private environment. Empty or live-mode settings fail
startup. Frontends require no Razorpay secret or payment environment variable.
Do not add a webhook secret or configure a webhook for this implementation.

Keep the existing Backend/Admin/Storefront URLs, encrypted browser session
storage, customer authentication and guest receipt vault configuration.

## Disposable database validation

From the workspace root, `node backend/scripts/wave2-postgres.mjs` creates a NEW
loopback PostgreSQL 18 cluster on a random port. It never reuses the application's
configured database. On Windows the executable must run under a normal user token
because PostgreSQL cannot start a server under the Codex restricted token.

`node backend/scripts/wave2-local-tests.mjs node_modules/vitest/vitest.mjs run
--config vitest.config.integration.ts` uses only that disposable cluster. The
fixtures create and remove randomly named test databases. The compatibility test
replays the historical migrations, inserts historical customer/order snapshots,
applies Wave 2, and compares the original records.

The payment migration is additive and transactional. PostgreSQL-only monetary
checks, a partial unique index for an unbound active attempt and the refund-balance
trigger must be retained in future migrations. The migration grants the six new
payment permissions to existing ADMIN and SUPER_ADMIN roles, preserving other
permissions and historical roles. Normal bootstrap seeds them for new installs.

## Provider verification

`node backend/scripts/wave2-razorpay-sandbox.mjs` creates and fetches a real Razorpay
TEST order if private test credentials are configured. It never collects a
payment. An order-API smoke result alone is not evidence of Checkout, capture or
refund success.

`browser/paid-commerce-journeys.test.mjs` uses real applications/PostgreSQL and an
explicit mocked Razorpay API/Checkout. Use `BROWSER_SQL_MIGRATIONS=true` to replay
all migrations through PostgreSQL directly in a newly created browser database;
Prisma migrate deploy is covered separately by the integration fixtures. For cold
Windows development builds the harness supports `BROWSER_COMPILER=turbopack`,
`BROWSER_STARTUP_TIMEOUT_MS=360000` and
`BROWSER_READY_REQUEST_TIMEOUT_MS=30000`. Navigation assertions wait for the
committed page and actual controls rather than an open development document stream.

`browser/razorpay-sandbox.test.mjs` exercises the REAL provider test Checkout,
Backend verification and refund APIs. It uses the documented Netbanking simulator
and rejects live credentials before making a request. It does not substitute a
fake provider. Provider-side challenges or account restrictions require manual
validation and must not be reported as passing automated tests.

## Manual staging journeys

1. Run the existing cart and checkout. The confirmation requires 100% payment.
   Open Razorpay test Checkout and complete a simulated payment. Confirm the
   Backend reports PAID and Admin displays the captured full amount.
2. Use a failed test payment and retry. Check that the original commercial order
   remains, its failed attempt remains visible and only full capture settles it.
3. Close the browser or interrupt verification after a provider payment. Return
   to the owned order and use Refresh payment status. Do not open another Checkout
   while a provider payment remains pending/authorized/uncertain.
4. Refund a partial amount in Admin, review the amount and reason, then confirm.
   Refresh the refund from Razorpay. Repeat for the remaining amount. Pending and
   uncertain requests already reserve their amount against additional refunds.
5. Confirm refunds do not reopen payment collection, cancel the commercial order
   or restore inventory. Those are separate commercial operations.
6. Cancel/expire an unpaid order while its attempt is open, then refresh a captured
   payment. Capture must remain recorded and the order must remain non-payable.
   An authorised reviewer can acknowledge review with a reason and separately
   issue an explicitly authorised refund; review never fabricates payment success.
7. Verify notification outbox entries. DEVELOPMENT_ACCEPTED is a mock adapter
   result; PROVIDER_ACCEPTED is provider acceptance, not confirmed delivery.
   Exercise real Resend delivery, temporary failures and retries in staging.

Existing order/reservation expiry remains authoritative. A payment recovered only
after inventory has been released requires review rather than silently
resurrecting an expired order. No automatic provider polling or refunds are used.
