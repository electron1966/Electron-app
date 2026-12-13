import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// In development the API runs on :4100; Vite proxies /api and /ws so the
// browser sees one origin (the refresh cookie is SameSite=Strict).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = env.VITE_API_PROXY || 'http://localhost:4100';
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: {
        '/api': { target, changeOrigin: false },
        '/ws': { target, ws: true },
      },
    },
    // lightweight-charts + React make up most of the main chunk; pages are split.
    build: { chunkSizeWarningLimit: 700 },
    test: { environment: 'node' },
  };
});
