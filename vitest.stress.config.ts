import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/stress/**/*.stress.test.ts'],
    setupFiles: ['tests/setup-home.ts'],
  },
});
