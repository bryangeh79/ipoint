import { webBuild } from '../../scripts/web-build';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    react(),
    webBuild('member'),
    VitePWA({
      registerType: 'autoUpdate',
      includeManifestIcons: false,
      manifest: {
        name: 'iPoint Member',
        short_name: 'iPoint',
        description: 'iPoint Consumption Reward Platform — Member Portal',
        theme_color: '#20b366',
        background_color: '#ffffff',
        display: 'standalone',
        scope: '/',
        start_url: '/',
        icons: [
          {
            src: '/icons/icon-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/icons/icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: '/icons/icon-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // The app entry stays out of the precache, so an offline launch reaches
        // offline.html instead of a sign-in screen that cannot work.
        globPatterns: ['offline.html', '**/*.{js,css,ico,png,svg,woff2}'],
        // NEVER cache POST responses, auth responses, KYC data, QR payloads, or profile/account data
        runtimeCaching: [
          {
            urlPattern: /^https?:\/\/.*\/api\/.*/,
            handler: 'NetworkOnly',
          },
          {
            urlPattern: ({ sameOrigin, request, url }) =>
              sameOrigin &&
              request.mode === 'navigate' &&
              !url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
            options: { precacheFallback: { fallbackURL: '/offline.html' } },
          },
        ],
        // Cleanup on logout — handled by a simple navigation re-fetch
        cleanupOutdatedCaches: true,
        navigateFallback: null,
      },
    }),
  ],
});
