import { defineConfig } from 'vitest/config';

// `npm run test:compare`: the specs of compare/, on src/ and on the version scripts/compare.mjs extracted.
export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./setup-vitest.ts'],
    include: ['compare/*.spec.ts'],
    testTimeout: 600_000,
  },
});
