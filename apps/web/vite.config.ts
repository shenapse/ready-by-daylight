import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { commitDefine } from '../../scripts/build-commit';
import { versionIcons } from '../../scripts/icon-version';

export default defineConfig({
  // Not `publicDir`: the build of the npm package turns that off.
  plugins: [react(), tailwindcss(), versionIcons(path.join(import.meta.dirname, 'public'))],
  define: commitDefine(import.meta.dirname),
  build: {
    rollupOptions: {
      treeshake: {
        // The sheet needs only BudouX's parser. Its unused HTML support imports a whole DOM for Node,
        // which Rollup keeps unless it knows that BudouX has no side effects.
        moduleSideEffects: (id) => !id.includes('/node_modules/budoux/'),
      },
    },
  },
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
