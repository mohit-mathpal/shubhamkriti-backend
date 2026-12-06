import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // This retained e2e file uses real PostgreSQL and migrate deploy. Run it
    // through the guarded integration configuration, never the safe API suite.
    exclude: ['test/catalogue-pricing-authorization.e2e-spec.ts'],
  },
});
