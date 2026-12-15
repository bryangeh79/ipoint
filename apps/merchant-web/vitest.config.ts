import { defineConfig } from 'vitest/config';
import { webBuild } from '../../scripts/web-build';

export default defineConfig({
  plugins: [webBuild('merchant')],
  test: {
    environment: 'jsdom',
    environmentOptions: { jsdom: { url: 'http://localhost/' } },
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.git/**'],
    css: true,
    globals: true,
  },
});
