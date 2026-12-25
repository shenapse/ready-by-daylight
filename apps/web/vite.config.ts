import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:8787',
        changeOrigin: true,
      },
      // OAuth discovery for Remote MCP is served by the Worker.
      '/.well-known': {
        target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:8787',
        changeOrigin: true,
      },
      // The documentation site: `pnpm dev:docs`.
      '/docs': {
        target: 'http://localhost:4322',
        changeOrigin: true,
        ws: true,
      },
      '/ws': {
        target: process.env.VITE_WS_PROXY_TARGET ?? 'ws://localhost:4321',
        ws: true,
      },
    },
  },
});
