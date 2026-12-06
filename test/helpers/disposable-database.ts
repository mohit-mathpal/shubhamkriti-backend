// This file is loaded only by the opt-in database integration configuration.
// A loopback address alone does not establish that the server is disposable.
const value = process.env.TEST_POSTGRES_ADMIN_URL;
if (process.env.TEST_DATABASE_DISPOSABLE !== 'true' || !value)
  throw new Error(
    'Database integration requires TEST_DATABASE_DISPOSABLE=true and an operator-verified empty local TEST_POSTGRES_ADMIN_URL',
  );
const url = new URL(value);
if (
  !['postgres:', 'postgresql:'].includes(url.protocol) ||
  !['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)
)
  throw new Error('Database integration refuses non-loopback targets');
// Prisma CLI fixtures override BOTH URLs to the newly-created random database.
// Production environment files must not be loaded for test execution.
