// ─── useVaultConfig Hook ─────────────────────────────────────
//
// Read/write VaultConfig from pluginData (global scope).

import { useState, useEffect, useCallback } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { PLUGIN_ID } from '../constants.ts';
import type { VaultConfig } from '../types/config.ts';

export function useVaultConfig() {
  const [config, setConfig] = useState<VaultConfig | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const api = getHostAPI();
    api.pluginData.getGlobal(PLUGIN_ID, 'config')
      .then((raw: VaultConfig | null | undefined) => {
        setConfig(raw ?? null);
      })
      .catch(() => {
        setConfig(null);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const saveConfig = useCallback(async (newConfig: VaultConfig) => {
    const api = getHostAPI();
    await api.pluginData.setGlobal(PLUGIN_ID, 'config', newConfig);
    setConfig(newConfig);
  }, []);

  const clearConfig = useCallback(async () => {
    const api = getHostAPI();
    await api.pluginData.removeGlobal(PLUGIN_ID, 'config');
    setConfig(null);
  }, []);

  return { config, loading, saveConfig, clearConfig };
}
