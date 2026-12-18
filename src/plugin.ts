// ─── VaultNeurone Plugin Entry Point (Workspace Mode) ────────
//
// Workspace-mode entry point for development:
//   1. Imports ZN APIs directly (available in monorepo)
//   2. Populates the hostAPI bridge
//   3. Calls the shared registerSlots()
//
// For external plugin mode, see plugin-external.ts.

// ─── Workspace-mode ZN imports ──────────────────────────────

import { pluginAPI as _pluginAPI } from 'zeroneurone-app/src/plugins/pluginAPI.ts';
import {
  registerPlugin as _registerPlugin,
  registerPlugins as _registerPlugins,
  unregisterPlugin as _unregisterPlugin,
} from 'zeroneurone-app/src/plugins/pluginRegistry.ts';
import _i18n from 'zeroneurone-app/src/i18n.ts';
import { useDossierStore as _useDossierStore } from 'zeroneurone-app/src/stores/index.ts';
import { useViewStore as _useViewStore } from 'zeroneurone-app/src/stores/index.ts';
import {
  dossierRepository as _dossierRepository,
} from 'zeroneurone-app/src/db/repositories/index.ts';
import { generateUUID as _generateUUID } from 'zeroneurone-app/src/utils/index.ts';

// ─── Bridge + shared registration ───────────────────────────

import { setHostAPI } from './hostAPI.ts';
import { registerSlots } from './plugin-slots.ts';

// ─── Workspace entry point ──────────────────────────────────

export async function initVaultNeurone(): Promise<void> {
  // Claim ownership synchronously, BEFORE any await and before main.tsx calls
  // loadExternalPlugins(). If a compiled vaultneurone.js is also deployed in
  // the host's /plugins, its external entry will see this flag and self-skip,
  // so workspace dev never ends up with two registered Vaults.
  (globalThis as Record<string, unknown>).__VN_WORKSPACE_DEV__ = true;

  setHostAPI({
    registerPlugin: _registerPlugin as any,
    registerPlugins: _registerPlugins as any,
    unregisterPlugin: _unregisterPlugin as any,
    isPluginDisabled: _pluginAPI.isPluginDisabled,
    i18n: _i18n,
    React: _pluginAPI.React,
    icons: _pluginAPI.icons,
    stores: {
      useDossierStore: _useDossierStore,
      useViewStore: _useViewStore,
      useUIStore: _pluginAPI.stores?.useUIStore,
    },
    repositories: {
      dossierRepository: _dossierRepository,
    },
    services: _pluginAPI.services,
    events: _pluginAPI.events as any,
    toast: _pluginAPI.toast,
    encryption: _pluginAPI.encryption,
    datalake: (_pluginAPI as any).datalake, // ZN v3+ only
    pluginData: _pluginAPI.pluginData,
    generateUUID: _generateUUID,
  });

  await registerSlots();
}
