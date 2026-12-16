import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** In development the API runs on :8080; in production it serves this app on one origin. */
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: process.env.API_URL ?? 'http://localhost:8080', rewrite: (p) => p.replace(/^\/api/, '') },
    },
  },
});
