// ─── Vite config: VaultNeurone External Plugin Build ─────────
//
// Produces a single ESM file (dist-plugin/vaultneurone.js) that can
// be dropped into ZN's plugins/ directory.
//
// Usage:  vite build --config vite.config.plugin.ts
//
// Key decisions:
//   - Entry: src/plugin-external.ts  (exports register(api))
//   - React/ReactDOM/Dexie: externalised → resolved from host
//   - @aws-sdk/client-s3: bundled (tree-shaken, ~50KB gzip)
//   - CSS: embedded (Tailwind classes from host, VN-specific minimal)
//   - Production: Terser minification, no sourcemap, drop console

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));
const isDev = process.argv.includes('--minify') && process.argv.includes('false');

export default defineConfig({
  plugins: [react(), tailwindcss()],

  build: {
    outDir: 'dist-plugin',
    emptyOutDir: true,

    lib: {
      entry: 'src/plugin-external.ts',
      formats: ['es'],
      fileName: () => 'vaultneurone.js',
    },

    rollupOptions: {
      external: [
        'react',
        'react-dom',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'dexie',
      ],
      output: {
        globals: {
          react: 'React',
          'react-dom': 'ReactDOM',
        },
        // Single chunk — no code splitting for plugin
        manualChunks: undefined,
        inlineDynamicImports: true,
      },
    },

    // Inline small assets as data URLs
    assetsInlineLimit: 200 * 1024,

    // Production: Terser with obfuscation. Dev: no minify.
    minify: isDev ? false : 'terser',
    sourcemap: isDev,

    terserOptions: isDev ? undefined : {
      compress: {
        drop_console: true,
        drop_debugger: true,
        passes: 2,
      },
      mangle: {
        properties: {
          regex: /^_/,
        },
      },
      format: {
        comments: false,
      },
    },
  },

  define: {
    __VN_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
});
