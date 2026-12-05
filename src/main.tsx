// ─── VaultNeurone Entry Point ─────────────────────────────────
//
// Wraps ZN's App: initializes the plugin then mounts the app.
// This is the Vite entry point for VN development.

// Polyfill crypto.randomUUID for non-secure contexts (HTTP LAN dev)
if (typeof crypto !== 'undefined' && !crypto.randomUUID) {
  crypto.randomUUID = () =>
    '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c: string) =>
      (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16),
    ) as `${string}-${string}-${string}-${string}-${string}`;
}

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// Initialize ZN's i18n before anything
import 'zeroneurone-app/src/i18n.ts';

// Import VN's styles (wraps ZN's CSS + adds @source for Tailwind v4)
import './index.css';

// ZN's App component
import App from 'zeroneurone-app/src/App.tsx';

// External plugin loader (for other plugins like OneNeurone)
import { loadExternalPlugins } from 'zeroneurone-app/src/services/pluginLoaderService.ts';

// VN plugin
import { initVaultNeurone } from './plugin.ts';

// Init VN plugin + load external plugins, then mount React
Promise.all([initVaultNeurone(), loadExternalPlugins()]).then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
