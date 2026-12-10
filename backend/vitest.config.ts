import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['tests/globalSetup.ts'],
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    // Test files share one database and some truncate and reseed it.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});

