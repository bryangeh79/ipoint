import { defineConfig } from 'vitest/config';
import { webBuild } from '../../scripts/web-build';

export default defineConfig({
  plugins: [webBuild('member')],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.git/**'],
    css: true,
    globals: true,
  },
});
