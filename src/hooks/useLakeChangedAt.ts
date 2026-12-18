// ─── useLakeChangedAt Hook ───────────────────────────────────
//
// Instant of the last DataLake change seen for a dossier (ZN v3, see
// services/lakeWatcher.ts), read again each time the watcher stores one.

import { useState, useEffect } from 'react';
import { getLakeChangedAt, onLakeChanged } from '../services/lakeWatcher.ts';

export function useLakeChangedAt(dossierId: string | null): string | null {
  const [changedAt, setChangedAt] = useState<string | null>(null);

  useEffect(() => {
    setChangedAt(null);
    if (!dossierId) return;
    let cancelled = false;
    const read = () => {
      getLakeChangedAt(dossierId).then((value) => {
        if (!cancelled) setChangedAt(value);
      });
    };
    read();
    const unsubscribe = onLakeChanged((id) => {
      if (id === dossierId) read();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [dossierId]);

  return changedAt;
}
