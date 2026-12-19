import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    setupFiles: ['./test/setup-e2e.ts'],
    /* les suites partagent la base de test (dont daily_llm_usage) : les exécuter une par une */
    fileParallelism: false,
    /* base distante (Neon) : chaque requête coûte plusieurs centaines de ms */
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
