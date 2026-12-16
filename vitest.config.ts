import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    // Server tests run in node; web component tests opt into jsdom per file.
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    // Timing checks that need a quiet machine run through `npm run test:stress` instead.
    exclude: ['**/node_modules/**', 'tests/stress/**'],
    setupFiles: ['tests/setup-home.ts'],
  },
});
