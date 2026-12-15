import { webBuild } from '../../scripts/web-build';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    webBuild('merchant'),
    VitePWA({
      registerType: 'autoUpdate',
      includeManifestIcons: false,
      manifest: {
        id: '/',
        name: 'iPoint Merchant',
        short_name: 'iPoint Merchant',
        lang: 'en',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#20b366',
        icons: [
          {
            src: '/icons/merchant-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/icons/merchant-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      },
      workbox: {
        globPatterns: ['offline.html', 'icons/*.png'],
        navigateFallback: null,
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // Only the app entry can fall back to the public offline page.
            // Authenticated API reads and writes pass directly to the network.
            urlPattern: ({ sameOrigin, request, url }) =>
              sameOrigin && request.mode === 'navigate' && url.pathname === '/',
            handler: 'NetworkOnly',
            options: { precacheFallback: { fallbackURL: '/offline.html' } },
          },
        ],
      },
    }),
  ],
});
