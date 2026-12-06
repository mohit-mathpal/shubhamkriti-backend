import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    setupFiles: ['./test/helpers/disposable-database.ts'],
    root: './',
    include: [
      'test/**/*.integration-spec.ts',
      'test/catalogue-pricing-authorization.e2e-spec.ts',
    ],
    fileParallelism: false,
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
