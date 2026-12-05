// ─── useBackupStatus Hook ────────────────────────────────────
//
// Read backup state for a specific dossier from pluginData.
// All hook instances refresh when notifyBackupStateChanged() is called.

import { useState, useEffect, useCallback } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { PLUGIN_ID } from '../constants.ts';
import type { BackupState } from '../types/events.ts';
import { INITIAL_BACKUP_STATE } from '../types/events.ts';

// ─── Global notification ────────────────────────────────────
// Any code can call notifyBackupStateChanged() to make all
// useBackupStatus instances re-fetch from pluginData.
const listeners = new Set<() => void>();

export function notifyBackupStateChanged(): void {
  listeners.forEach((cb) => cb());
}

// ─── Hook ────────────────────────────────────────────────────

export function useBackupStatus(dossierId: string | null) {
  const [state, setState] = useState<BackupState>(INITIAL_BACKUP_STATE);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  // Subscribe to global notifications
  useEffect(() => {
    const cb = () => setRefreshKey((k) => k + 1);
    listeners.add(cb);
    return () => { listeners.delete(cb); };
  }, []);

  useEffect(() => {
    if (!dossierId) {
      setState(INITIAL_BACKUP_STATE);
      setLoading(false);
      return;
    }

    const api = getHostAPI();
    api.pluginData.get(PLUGIN_ID, dossierId, 'backup-state')
      .then((raw: BackupState | null | undefined) => {
        setState(raw ?? INITIAL_BACKUP_STATE);
      })
      .catch(() => {
        setState(INITIAL_BACKUP_STATE);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [dossierId, refreshKey]);

  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  return { ...state, loading, refresh };
}
