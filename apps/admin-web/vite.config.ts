import { webBuild } from '../../scripts/web-build';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), webBuild('admin')],
});
