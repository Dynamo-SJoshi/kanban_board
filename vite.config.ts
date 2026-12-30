import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.webp', 'icon-512.webp', 'favicon.png', 'push-sw.js'],
      workbox: {
        importScripts: ['push-sw.js'],
      },
      manifest: {
        name: 'Northstar Board',
        short_name: 'Northstar',
        description: 'A beautifully designed Kanban board for focused work.',
        theme_color: '#0f172a',
        icons: [
          {
            src: 'favicon.webp',
            sizes: '192x192',
            type: 'image/webp',
          },
          {
            src: 'icon-512.webp',
            sizes: '512x512',
            type: 'image/webp',
          },
          {
            src: 'favicon.png',
            sizes: '192x192',
            type: 'image/png',
          },
        ],
      },
    }),
  ],
})
