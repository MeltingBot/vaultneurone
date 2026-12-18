// ─── VaultNeurone External Plugin Entry Point ────────────────
//
// Loaded by ZN's pluginLoaderService from /plugins/vaultneurone.js.
// ZN calls `register(api)` with its pluginAPI object.
//
// This module:
//   1. Maps the pluginAPI to our VaultHostAPI bridge
//   2. Calls the shared registerSlots()

import { setHostAPI } from './hostAPI.ts';
import type { VaultHostAPI } from './hostAPI.ts';
// Utilities ZN's stylesheet may not hold (see plugin-utilities.css).
import utilitiesCss from './plugin-utilities.css?inline';

function injectUtilities(): void {
  if (document.getElementById('vaultneurone-utilities')) return;
  const style = document.createElement('style');
  style.id = 'vaultneurone-utilities';
  style.textContent = utilitiesCss;
  document.head.appendChild(style);
}

/**
 * External plugin entry point.
 *
 * Called by ZN's plugin loader: `mod.register(pluginAPI)`.
 */
export async function register(api: any): Promise<void> {
  injectUtilities();
  // If the workspace dev build is active (monorepo `npm run dev`), it has
  // already registered VaultNeurone from source. Skip this deployed copy to
  // avoid a duplicate registration. In a real ZN install this flag is never
  // set, so the compiled plugin registers normally.
  if ((globalThis as Record<string, unknown>).__VN_WORKSPACE_DEV__) {
    return;
  }

  const hostAPI: VaultHostAPI = {
    registerPlugin: api.registerPlugin,
    registerPlugins: api.registerPlugins,
    unregisterPlugin: api.unregisterPlugin,
    isPluginDisabled: api.isPluginDisabled,
    React: api.React,
    icons: api.icons,
    i18n: api.i18n,
    stores: api.stores,
    repositories: api.repositories,
    services: api.services,
    events: api.events,
    toast: api.toast,
    encryption: api.encryption,
    datalake: api.datalake, // ZN v3+: DataLake changes (lakeWatcher)
    pluginData: api.pluginData,
    generateUUID: api.generateUUID,
  };

  setHostAPI(hostAPI);

  // Dynamic import: only load vault code after hostAPI is set
  const { registerSlots } = await import('./plugin-slots.ts');
  await registerSlots();
}
