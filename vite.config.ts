// ─── Vite config: VaultNeurone Dev Mode ──────────────────────
//
// Launches ZN as a full app with VN plugin pre-loaded.
// Entry: src/main.tsx → imports ZN's App + initializes VN plugin.
//
// Usage:  npm run dev  (or: vite)

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const znPkg = JSON.parse(readFileSync('../zeroneurone/package.json', 'utf-8'));
const vnPkg = JSON.parse(readFileSync('./package.json', 'utf-8'));

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],

  publicDir: resolve(__dirname, '../zeroneurone/public'),

  server: {
    port: 5175,
  },

  define: {
    __APP_VERSION__: JSON.stringify(`${znPkg.version}+vn${vnPkg.version}`),
    __VN_VERSION__: JSON.stringify(vnPkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __GIT_COMMIT__: JSON.stringify('dev'),
  },
});
