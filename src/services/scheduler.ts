// ─── Auto-Backup Scheduler ───────────────────────────────────
//
// Watches for dossier changes and triggers automatic backups.
// Respects: tab visibility, encryption state, minimum intervals.

import { getHostAPI } from '../hostAPI.ts';
import {
  PLUGIN_ID,
  DEFAULT_AUTO_BACKUP_INTERVAL_MINUTES,
  MIN_AUTO_BACKUP_INTERVAL_MINUTES,
} from '../constants.ts';
import { createCryptoProvider } from '../crypto/cryptoFactory.ts';
import { createDEKBridge, type DEKBridge } from '../crypto/dekBridge.ts';
import { prepareAdapter } from '../storage/adapterFactory.ts';
import { performFullBackup } from './backupService.ts';
import { repairDossier } from './maintenanceService.ts';
import { dossierLastChange } from './lastChange.ts';
import { isRestoreInProgress } from './restoreGuard.ts';
import type { VaultConfig } from '../types/config.ts';

/** Delay before the auto-backup tries again while a restore runs. */
export const RESTORE_RETRY_MS = 30_000;

export interface Scheduler {
  /** Start the scheduler. No-op if already running. */
  start(): void;
  /** Pause the scheduler (e.g. tab hidden, session locked). */
  pause(): void;
  /** Resume the scheduler after a pause. */
  resume(): void;
  /** Stop the scheduler and clean up all resources. */
  destroy(): void;
  /** Whether the scheduler is currently active */
  isRunning(): boolean;
}

/**
 * Whether the last backup is at least as recent as the last change.
 * Compares instants, not values: ZN's `updatedAt` is a Date while
 * `lastBackupAt` is an ISO string, and `string >= Date` is always false,
 * which made every dossier look dirty on every tick.
 */
export function isBackupUpToDate(
  lastBackupAt: string | Date | null | undefined,
  updatedAt: string | Date | number | null | undefined,
): boolean {
  if (!lastBackupAt || !updatedAt) return false;
  const backup = new Date(lastBackupAt).getTime();
  const change = new Date(updatedAt).getTime();
  if (Number.isNaN(backup) || Number.isNaN(change)) return false;
  return backup >= change;
}

/**
 * Create the auto-backup scheduler.
 * Must be called after config is loaded and vault is unlocked.
 */
export function createScheduler(config: VaultConfig): Scheduler {
  const api = getHostAPI();
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let paused = false;
  let backupInProgress = false;
  let dekBridge: DEKBridge | null = null;
  const cleanups: Array<() => void> = [];

  const intervalMs = Math.max(
    config.autoBackupIntervalMinutes || DEFAULT_AUTO_BACKUP_INTERVAL_MINUTES,
    MIN_AUTO_BACKUP_INTERVAL_MINUTES,
  ) * 60 * 1000;

  // ─── Core tick ────────────────────────────────────────────

  async function tick() {
    if (!running || paused || backupInProgress) return;
    if (document.hidden) return; // Don't run when tab is backgrounded
    if (isRestoreInProgress()) { scheduleNext(); return; } // tried again soon

    backupInProgress = true;
    try {
      await backupAllDirtyDossiers();
    } catch {
      // Errors are saved per-dossier in backup-state, no global error here
    } finally {
      backupInProgress = false;
      scheduleNext();
    }
  }

  async function backupAllDirtyDossiers() {
    const allDossiers = await api.repositories.dossierRepository.getAll();
    const crypto = await createCryptoProvider(config);
    const adapter = await prepareAdapter(config);

    for (const dossier of allDossiers) {
      if (!running || paused) break;
      // A restore started meanwhile: its dossier may be half loaded
      if (isRestoreInProgress()) break;

      // In DEK mode, re-check encryption state before each dossier
      // to handle session lock that may occur mid-batch.
      if (config.encryptionMode === 'dek' && !api.encryption.isUnlocked()) break;

      try {
        // Check if dossier needs backup
        const state = await api.pluginData.get(PLUGIN_ID, dossier.id, 'backup-state');
        if (state?.status === 'backing-up') continue; // Already in progress

        // The dossier's own change or its DataLake's (ZN v3), the later one
        if (isBackupUpToDate(state?.lastBackupAt, dossierLastChange(dossier))) continue;

        // If the previous attempt failed, clean any objects it left orphaned
        // before retrying (targeted + cheap — only error-state dossiers).
        if (state?.status === 'error') {
          try { await repairDossier(dossier.id, adapter, crypto); } catch { /* best-effort */ }
        }

        // Perform backup
        await performFullBackup(
          dossier.id,
          dossier.name,
          adapter,
          crypto,
          config.vaultId,
        );
      } catch {
        // Per-dossier errors handled in performFullBackup
      }
    }
  }

  function scheduleNext() {
    clearTimer();
    if (running && !paused) {
      // A restore in progress: try again once it is likely over
      timerId = setTimeout(tick, isRestoreInProgress() ? RESTORE_RETRY_MS : intervalMs);
    }
  }

  function clearTimer() {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  // ─── Visibility handling ──────────────────────────────────

  function onVisibilityChange() {
    if (document.hidden) {
      clearTimer(); // Don't tick while hidden
    } else if (running && !paused) {
      scheduleNext(); // Resume timer when visible
    }
  }

  // ─── Event-driven dirty detection ─────────────────────────

  function onDossierUpdated() {
    // A dossier was modified — if we're idle and the next tick is far away,
    // reschedule to run sooner (debounce: 30s after last change)
    if (!running || paused || backupInProgress) return;
    clearTimer();
    timerId = setTimeout(tick, 30_000);
  }

  // ─── Public API ───────────────────────────────────────────

  return {
    start() {
      if (running) return;
      running = true;
      paused = false;

      // Listen to tab visibility
      document.addEventListener('visibilitychange', onVisibilityChange);
      cleanups.push(() => document.removeEventListener('visibilitychange', onVisibilityChange));

      // Listen to dossier changes. ZN v3: a DataLake change emits
      // dossier:dataLakeChanged, not dossier:updated (unknown before v3: never fires)
      for (const type of ['dossier:updated', 'dossier:dataLakeChanged']) {
        try {
          cleanups.push(api.events.on(type, onDossierUpdated));
        } catch {
          // Fallback: rely on interval-based checks only
        }
      }

      // DEK mode: pause when locked, resume when unlocked
      if (config.encryptionMode === 'dek') {
        dekBridge = createDEKBridge();

        const unsubLock = dekBridge.onLock(() => {
          paused = true;
          clearTimer();
        });
        cleanups.push(unsubLock);

        const unsubReady = dekBridge.onReady(() => {
          paused = false;
          scheduleNext();
        });
        cleanups.push(unsubReady);

        // If currently locked, start paused
        if (dekBridge.getState() === 'locked') {
          paused = true;
        }
      }

      // First tick after a short delay (let the app settle)
      timerId = setTimeout(tick, 5_000);
    },

    pause() {
      paused = true;
      clearTimer();
    },

    resume() {
      paused = false;
      if (running) scheduleNext();
    },

    destroy() {
      running = false;
      paused = false;
      clearTimer();
      for (const cleanup of cleanups) cleanup();
      cleanups.length = 0;
      dekBridge?.destroy();
      dekBridge = null;
    },

    isRunning() {
      return running && !paused;
    },
  };
}
