import { defineConfig } from 'vite';

/**
 * The page runs on :5199; its own server (server.ts, webhooks) on :5198.
 * Add http://localhost:5199 to your app's allowed web addresses in the
 * Warrant Desk developer console.
 */
export default defineConfig({
  server: {
    port: 5199,
    strictPort: true,
    proxy: { '/server': { target: `http://localhost:${process.env.SERVER_PORT ?? 5198}`, rewrite: (p) => p.replace(/^\/server/, '') } },
  },
});
