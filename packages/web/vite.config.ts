/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The SPA is served at the root, beside the API under `/api` (register X5): one
// origin, which the session cookies and the same-origin check need. A future
// staff/admin split would be a route-level split under `/staff`, not a base path.
// `VITE_BASE` stays for a host that genuinely needs a subpath.
const base = process.env.VITE_BASE ?? '/';

// The API a local `vite` dev server forwards `/api` to — `npm run dev -w @cafe/server`.
const apiTarget = process.env.VITE_DEV_API_TARGET ?? 'http://127.0.0.1:3000';

export default defineConfig(({ command, isPreview }) => ({
  // The dev server always serves from `/`, so `APP_URL=http://localhost:5173` card links
  // resolve. `vite preview` serves a built bundle, so it keeps the base that was built with.
  base: command === 'serve' && !isPreview ? '/' : base,
  plugins: [react()],
  server: {
    // Same contract as `ops/nginx/default.conf`: one origin, `/api` stripped before the API
    // sees it. The browser's `Origin` stays `http://localhost:5173`, which the server's
    // ALLOWED_ORIGINS must name.
    proxy: {
      '/api': {
        target: apiTarget,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  test: {
    globals: true,
    // Two projects — `ui` (jsdom, stubbed services) and `live` (the real server).
    workspace: './vitest.suites.ts',
  },
}));
