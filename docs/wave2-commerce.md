# Wave 2 implementation plan and API contract

Inspected: Nest modules, Prisma migrations, decimal INR order snapshots, checkout
idempotency, guest Cart token and GuestOrderClaim ownership, expiring inventory
reservations, live customer/staff guards, two-role RBAC, AuthAuditEvent, existing
Twilio/Resend development adapters, Admin resource client, Storefront receipt
vault and server-side account sessions. No existing payment architecture or
commerce notification outbox exists. Existing order lifecycle is limited to
AWAITING_PAYMENT, CONFIRMED, CANCELLED and EXPIRED.

## Implementation slices

1. Add payment persistence/provider configuration and full-payment Checkout in
   the existing receipt/customer flows. Preserve immutable order snapshots.
2. Verify HMAC and independently fetch provider facts. Manual refresh discovers
   payments without browser callbacks. Consume stock using the inventory service
   in a transaction separate from durable capture recording. Serialize on Order.
3. Extend existing Admin navigation/order screens with payment history, RBAC,
   status refresh and audited reconciliation.
4. Reserve full/partial refund amounts under the same order lock; call actual
   Razorpay refund APIs with provider idempotency; refresh uncertain requests.
5. Extend delivery adapters with commerce messages and persist an outbox with
   deduplication/retries. No webhook, automatic refund or payment polling.
6. Validate schema, replay migrations on disposable PostgreSQL, run unit,
   database/API, browser journeys, typecheck, lint and builds. Report external
   test-mode dependencies honestly.

## Routes (prefix /api/v1)

Guest base: `/orders/:orderId/payments`, original `X-Cart-Token` required.
Customer base: `/customer/orders/:orderId/payments`, live customer bearer required.
Both use public order UUIDs and enforce existing ownership/guest claims.

| Method | Suffix | Body | Result |
| --- | --- | --- | --- |
| GET | (base) | none | PaymentSummary including attempts and refunds |
| POST | /initiate | `{idempotencyKey: UUID}` | CheckoutIntent with public key, provider order, integer amountPaise, currency INR, attemptId |
| POST | /verify | `{attemptId: UUID, razorpay_order_id, razorpay_payment_id, razorpay_signature}` | PaymentSummary after signature and provider verification |
| POST | /refresh | `{}` | Provider-reconciled PaymentSummary |

No payment amount/mode/percentage/balance fields are accepted. Strict DTOs reject
unknown fields. Modal dismissal is not proof of failure. Retry first refreshes
the existing provider order. It never creates another commercial order. One
provider order has partial_payment=false and is reused across attempts. Unknown
order-creation responses are recovered by receipt. After a 30-second cooldown
and an authoritative absence lookup, creation may retry using the SAME unique
provider receipt and full amount. No second provider receipt is created.

Admin routes use live staff bearer and existing PermissionGuard:

| Method | Route | Permission |
| --- | --- | --- |
| GET | /admin/payments?page=1&limit=20&search=&status=&refundStatus= | payments.read |
| GET | /admin/payments/:paymentId | payments.details |
| GET | /admin/orders/:orderId/payments | payments.details |
| POST | /admin/orders/:orderId/payments/refresh | payments.refresh |
| POST | /admin/orders/:orderId/payments/:paymentId/refunds | payments.refund |
| GET | /admin/refunds/:refundId | payments.details |
| POST | /admin/refunds/:refundId/refresh | payments.refresh |
| GET | /admin/payment-exceptions?page=1&limit=20 | payments.reconciliation.read |
| POST | /admin/payment-exceptions/:exceptionId/resolve | payments.reconciliation.resolve |

Refund body: `{amountPaise: positive integer, reason: string, idempotencyKey: UUID}`.
Resolve body: `{reason: string}`. Resolution acknowledges review, never marks paid,
changes provider facts, cancels an order, or automatically refunds it. Refresh can
reopen an exception if its underlying issue remains unresolved.

All totals in new payment APIs are integer paise. PaymentSummary distinguishes
commercialStatus, paymentStatus, refundStatus, capturedPaise, refundedPaise and
reservedRefundPaise. Refund availability subtracts processed AND uncertain/pending
requests. Public views omit internal review reasons, staff identities and secrets.
Errors follow Nest statusCode/message/error, including 400 validation/signature,
404 ownership, 403 permission, 409 ineligible/conflict, 429 throttling and 503
provider unavailable (financial outcomes may remain uncertain).

## Financial invariants

Capture facts commit before fulfilment processing so stock/order errors cannot
erase captured money. Settlement requires exact full amount, INR, bound provider
references, captured=true and eligible unexpired commercial order/reservations.
Expiry and settlement use the same Order lock. Late/mismatched/duplicate capture
creates review evidence and never resurrects orders. PAID is permanent through
refunds. Refunds and order lifecycle remain independent.

Provider REST API uses fixed https://api.razorpay.com/v1 and test keys only.
Checkout uses https://checkout.razorpay.com/v1/checkout.js. Signature is HMAC SHA256
over the stored provider order ID + '|' + provider payment ID. Authorized payments
are explicitly captured for the full validated amount, then re-fetched. No browser
callback, client ID or authorization alone settles an order.

References: [Checkout verification](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/),
[Refund idempotency](https://github.com/razorpay/markdown-docs/blob/master/api/refunds/normal-refunds-idempotent.md),
[Capture settings](https://github.com/razorpay/markdown-docs/blob/master/payments/payments/capture-settings/api.md).
