# Milestone 5A browser verification

This uses declared playwright-core, installed Chrome (or CHROME_EXECUTABLE), the existing Nest test module infrastructure and disposable loopback PostgreSQL 18. No browser or paid service is installed or provisioned. The test creates and removes a uniquely named database; it rejects remote database hosts. It never reads the backend `.env`.

Build backend and validate all three independent applications first. From backend, with Node 22+ on PATH:

```powershell
$env:TEST_POSTGRES_ADMIN_URL='postgresql://LOCAL_TEST_USER:LOCAL_TEST_PASSWORD@127.0.0.1:55486/postgres'
$env:DATABASE_URL='postgresql://acceptance_runtime:LOCAL_RUNTIME_PASSWORD@127.0.0.1:55486/LOCAL_ACCEPTANCE_DATABASE'
$env:CHROME_EXECUTABLE='C:/Program Files/Google/Chrome/Application/chrome.exe'
node --test --test-force-exit --test-reporter=tap browser/catalogue-journey.test.mjs
```

The local test launcher uses ports 3100 (Nest), 3101 (admin Next dev) and 3102 (storefront Next dev); they must be free. Local HTTP verifies development cookies, while production Secure cookies/origin configuration are covered separately by session tests/builds. The test starts real frontend processes and a real Nest application. Fixture credentials are disposable test data. Image bytes are generated and decoded by sharp, then uploaded through the admin UI. No fixture data is committed to a runtime database.

For the PostgreSQL acceptance extension, DATABASE_URL must select the separately provisioned, non-owner `acceptance_runtime` login on the same verified local cluster as TEST_POSTGRES_ADMIN_URL. Its database pathname is replaced with the fixture's generated database. The migration owner grants only test database DML and revokes protected operations. Never supply a production URL. These placeholders describe configuration, not an approved database: verify cluster identity/isolation before running the fixture's CREATE/DROP operations.

Frontend inputs are copied to unique workspace `.tmp/postgres-acceptance-frontends/` directories without environment files; installed dependencies are reused through a junction/symlink. Separate build output preserves a user's already running dev server. The test launcher uses the installed Next webpack mode and bounded readiness polling. Background cart/order/inventory cleanup is disabled in this fixture so explicit assertions own lifecycle changes.

The expanded journey also checks effective metal-rate changes, two sibling pricing editors plus an independent stale tab, conflict recovery, variant-only preservation, persisted cart withdrawal, checkout rejection/no invalid order, archive/media/cart withdrawal, ADMIN staff-management rejection, database status and transaction isolation statements. These checks require an actually successful run; adding them does not establish acceptance. See the workspace PostgreSQL acceptance report for executed outcomes and unresolved blockers.

Checks include login, protected navigation, product/default-variant editing, price configuration and server rounding, second variant creation, real multipart upload, private drafts/images, invalid file rejection, publication, public filtering/detail and sensitive-field exclusion, storefront discovery/variant price/stock/inspection states, mobile overflow/keyboard controls, live grant denial, archive and logout. Test TAP output and trace describe actual executed subtests. A missing database/browser is a failure, not a passing skip. Session refresh and storage failure cases are additionally covered in unit and PostgreSQL suites.

Production builds are separate gates. Do not run the browser test against production or a remote database. The fixture cleans up only its own database/temp directory and stops its owned processes. Browser evidence is written under `.tmp/milestone5a-verification/`.
