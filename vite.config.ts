import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  let isHmrOrWsDisabled = false;
  return {
    plugins: [
      {
        name: 'disable-hmr-client-ws',
        apply: 'serve',
        enforce: 'post',
        configResolved(config) {
          isHmrOrWsDisabled = config.server.hmr === false || config.server.ws === false;
        },
        transform(code, id) {
          if (!isHmrOrWsDisabled) return null;
          const cleanId = id.split('?')[0].replace(/\\/g, '/');
          if (cleanId.endsWith('/vite/dist/client/client.mjs')) {
            const target = 'const createWebSocketModuleRunnerTransport = (options) => {';
            if (code.includes(target)) {
              const patched = code.replace(
                target,
                'const createWebSocketModuleRunnerTransport = () => ({ connect() {}, disconnect() {}, send() {} }); const __unusedCreateWebSocketModuleRunnerTransport = (options) => {'
              );
              return { code: patched, map: null };
            }
          }
          return null;
        },
      },
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        useCredentials: true,
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'offline.html',
          'play-store-feature-graphic.png',
          'screenshots/mobile-chats.png',
          'screenshots/desktop-chats.png',
        ],
        manifest: {
          id: '/',
          dir: 'ltr',
          lang: 'en',
          name: 'CZ Chat',
          short_name: 'CZ Chat',
          description: 'Installable mobile-first messaging and voice/video calling app with Gmail login and unique UID friend networking.',
          theme_color: '#0A0A0C',
          background_color: '#070709',
          display: 'standalone',
          display_override: ['window-controls-overlay', 'standalone', 'minimal-ui'],
          orientation: 'portrait-primary',
          prefer_related_applications: false,
          related_applications: [],
          handle_links: 'preferred',
          launch_handler: {
            client_mode: 'navigate-existing',
          },
          edge_side_panel: {
            preferred_width: 400,
          },
          categories: ['social', 'communication'],
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
          screenshots: [
            {
              src: '/screenshots/mobile-chats.png',
              sizes: '1080x1920',
              type: 'image/png',
              form_factor: 'narrow',
              label: 'CZ Chat mobile messaging in Black, Royal Gold & White',
            },
            {
              src: '/screenshots/desktop-chats.png',
              sizes: '1280x720',
              type: 'image/png',
              form_factor: 'wide',
              label: 'CZ Chat desktop split-pane messaging and HD calls',
            },
          ],
          shortcuts: [
            {
              name: 'Chats',
              short_name: 'Chats',
              url: '/?tab=chats',
              icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
            },
            {
              name: 'Add Friend',
              short_name: 'Add UID',
              url: '/?tab=friends',
              icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          navigateFallbackDenylist: [
            /^\/api\//,
            /^\/ws/,
            /^\/__\//,
            /^\/\.well-known\//,
            /^\/manifest\.webmanifest$/,
            /^\/sw\.js$/,
          ],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'classic',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
