// ─── DataLake change watcher (ZN v3) ─────────────────────────
//
// ZN v3 does not touch `dossier.updatedAt` when a dossier's DataLake
// changes, and emits no plugin event for it (doc/spec-zn-v3-datalake-vault.md
// §4). `api.datalake.onChange(dossierId, cb)` does tell, per dossier, for
// the changes made in this tab. The watcher keeps the instant of the last
// change in pluginData ('lake-changed-at'), so the badge, the scheduler and
// "Back up all" see such a dossier as dirty.
//
// Before ZN v3 (no `api.datalake`) it does nothing.

import { getHostAPI } from '../hostAPI.ts';
import { PLUGIN_ID } from '../constants.ts';

export const LAKE_CHANGED_KEY = 'lake-changed-at';

/** A burst of DataLake writes (an import by batches) is stored once. */
export const LAKE_WRITE_DELAY_MS = 1000;

// ─── Change notification ─────────────────────────────────────

const listeners = new Set<(dossierId: string) => void>();

/** Called once the change of a dossier's DataLake is stored. Returns the unsubscribe function. */
export function onLakeChanged(cb: (dossierId: string) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

// ─── Reading ─────────────────────────────────────────────────

/** Instant (ISO) of the last DataLake change seen for this dossier, or null. */
export async function getLakeChangedAt(dossierId: string): Promise<string | null> {
  try {
    const value = await getHostAPI().pluginData.get(PLUGIN_ID, dossierId, LAKE_CHANGED_KEY);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * The later of a dossier's own change and its DataLake's: what a backup
 * must cover. Values that are not dates are left out; null if none is.
 */
export function latestChange(
  updatedAt: string | Date | number | null | undefined,
  lakeChangedAt: string | null | undefined,
): Date | null {
  let latest: number | null = null;
  for (const value of [updatedAt, lakeChangedAt]) {
    if (value === null || value === undefined || value === '') continue;
    const ms = new Date(value).getTime();
    if (!Number.isNaN(ms) && (latest === null || ms > latest)) latest = ms;
  }
  return latest === null ? null : new Date(latest);
}

// ─── Watching ────────────────────────────────────────────────

/** Whether this ZN tells plugins of DataLake changes (ZN v3+). */
export function hasLakeWatch(): boolean {
  return typeof getHostAPI().datalake?.onChange === 'function';
}

/**
 * Subscribe to the DataLake changes of every dossier: those listed now, and
 * those created, imported or opened later. Returns the stop function, which
 * stores the changes not written yet.
 */
export function startLakeWatcher(): () => void {
  const api = getHostAPI();
  const datalake = api.datalake;
  if (!datalake || typeof datalake.onChange !== 'function') return () => {};

  const subscriptions = new Map<string, () => void>();
  const pending = new Map<string, string>(); // dossierId → instant of the change
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  async function flush(): Promise<void> {
    timer = null;
    const batch = [...pending];
    pending.clear();
    for (const [dossierId, changedAt] of batch) {
      try {
        await api.pluginData.set(PLUGIN_ID, dossierId, LAKE_CHANGED_KEY, changedAt);
      } catch {
        continue; // dossier gone, or storage refused: nothing to tell
      }
      for (const cb of listeners) {
        try { cb(dossierId); } catch { /* a listener's error stays its own */ }
      }
    }
  }

  function record(dossierId: string): void {
    if (stopped) return;
    pending.set(dossierId, new Date().toISOString());
    timer ??= setTimeout(() => { void flush(); }, LAKE_WRITE_DELAY_MS);
  }

  function watch(dossierId: string | undefined): void {
    if (stopped || !dossierId || subscriptions.has(dossierId)) return;
    try {
      subscriptions.set(dossierId, datalake!.onChange(dossierId, () => record(dossierId)));
    } catch {
      // A dossier ZN cannot watch: its DataLake changes are not seen
    }
  }

  function unwatch(dossierId: string | undefined): void {
    if (!dossierId) return;
    subscriptions.get(dossierId)?.();
    subscriptions.delete(dossierId);
    pending.delete(dossierId);
  }

  const eventCleanups: Array<() => void> = [];
  for (const type of ['dossier:created', 'dossier:imported', 'dossier:opened'] as const) {
    try { eventCleanups.push(api.events.on(type, (e) => watch(e?.dossierId))); } catch { /* event not known */ }
  }
  for (const type of ['dossier:deleted', 'dossier:purged'] as const) {
    try { eventCleanups.push(api.events.on(type, (e) => unwatch(e?.dossierId))); } catch { /* event not known */ }
  }

  void (async () => {
    try {
      const dossiers = await api.repositories.dossierRepository.getAll();
      for (const d of dossiers ?? []) watch(d?.id);
    } catch {
      // The list is not readable: dossiers are watched as they are opened
    }
  })();

  return () => {
    stopped = true;
    for (const cleanup of eventCleanups) cleanup();
    for (const unsubscribe of subscriptions.values()) unsubscribe();
    subscriptions.clear();
    if (timer !== null) {
      clearTimeout(timer);
      void flush();
    }
  };
}
