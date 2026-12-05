// ─── useScheduler Hook ───────────────────────────────────────
//
// Manages the scheduler lifecycle from React components.
// Starts/stops based on config.autoBackup and vault unlock state.

import { useEffect, useRef } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { PLUGIN_ID } from '../constants.ts';
import { createScheduler, type Scheduler } from '../services/scheduler.ts';
import { isVaultUnlocked, onVaultLockChange } from '../crypto/cryptoFactory.ts';
import type { VaultConfig } from '../types/config.ts';

// Module-level trigger so external callers (e.g. config save) can force
// the scheduler to re-evaluate the latest config without a full reload.
let requestRestart: (() => void) | null = null;

/**
 * Ask the mounted scheduler to re-read config and start/stop accordingly.
 * No-op if the scheduler hook is not mounted.
 */
export function restartScheduler(): void {
  requestRestart?.();
}

/**
 * Hook that manages the auto-backup scheduler lifecycle.
 * Should be rendered once in the app:global slot.
 */
export function useScheduler(): void {
  const schedulerRef = useRef<Scheduler | null>(null);

  useEffect(() => {
    const api = getHostAPI();
    let destroyed = false;

    function stop() {
      schedulerRef.current?.destroy();
      schedulerRef.current = null;
    }

    async function startIfNeeded() {
      if (destroyed || schedulerRef.current) return; // already running

      const config: VaultConfig | null = await api.pluginData.getGlobal(PLUGIN_ID, 'config');
      if (destroyed || schedulerRef.current || !config || !config.autoBackup) return;

      // Standalone mode requires the vault to be unlocked (VEK in memory).
      // We re-attempt via onVaultLockChange once the user unlocks.
      if (config.encryptionMode === 'standalone' && !isVaultUnlocked()) return;

      // DEK mode: the scheduler handles lock/unlock internally via DEKBridge.
      const scheduler = createScheduler(config);
      schedulerRef.current = scheduler;
      scheduler.start();
    }

    // React to standalone vault unlock/lock transitions.
    const unsubLock = onVaultLockChange((unlocked) => {
      if (unlocked) startIfNeeded();
      else stop(); // standalone vault locked → nothing can be backed up
    });

    // Allow config saves to force a re-evaluation of the running scheduler.
    requestRestart = () => { stop(); startIfNeeded(); };

    startIfNeeded();

    return () => {
      destroyed = true;
      unsubLock();
      if (requestRestart) requestRestart = null;
      stop();
    };
  }, []);
}
