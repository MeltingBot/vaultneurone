// ─── Maintenance Service ─────────────────────────────────────
//
// Vault repair: garbage-collect content-addressed objects that are no
// longer referenced by any snapshot. Orphans are left behind when a
// backup fails mid-upload (objects uploaded, manifest never written) or
// after manual snapshot edits.

import { OBJECTS_DIR } from '../constants.ts';
import { hashDossierId } from './indexService.ts';
import { loadDossierManifest, listRemoteDossiers } from './restoreService.ts';
import { snapshotRefPaths } from '../types/manifest.ts';
import type { StorageAdapter } from '../storage/storageAdapter.ts';
import type { CryptoProvider } from '../types/events.ts';

export interface RepairResult {
  /** Objects deleted because no snapshot referenced them. */
  removed: number;
  /** Objects kept (still referenced). */
  kept: number;
}

/** Remove orphaned objects for an already-hashed dossier. */
async function repairByHash(
  dossierHash: string,
  adapter: StorageAdapter,
  crypto: CryptoProvider,
): Promise<RepairResult> {
  // Build the set of referenced object paths from every snapshot.
  const referenced = new Set<string>();
  const manifest = await loadDossierManifest(adapter, crypto, dossierHash);
  if (manifest) {
    for (const snap of manifest.snapshots) {
      for (const path of snapshotRefPaths(snap)) referenced.add(path);
    }
  }

  // List actual objects on the backend and delete the unreferenced ones.
  const objects = await adapter.list(`${dossierHash}/${OBJECTS_DIR}`);
  const orphans = objects.filter(p => !referenced.has(p));

  for (const path of orphans) {
    await adapter.delete(path).catch(() => { /* best-effort */ });
  }

  return { removed: orphans.length, kept: objects.length - orphans.length };
}

/**
 * Remove orphaned objects for a single dossier on the backend.
 * An object is orphaned when its path is not referenced by any snapshot
 * in the dossier's manifest.
 */
export async function repairDossier(
  dossierId: string,
  adapter: StorageAdapter,
  crypto: CryptoProvider,
): Promise<RepairResult> {
  const dossierHash = await hashDossierId(dossierId);
  return repairByHash(dossierHash, adapter, crypto);
}

export interface VaultRepairResult {
  /** Number of dossiers scanned. */
  dossiers: number;
  /** Total orphaned objects removed across all dossiers. */
  removed: number;
}

/**
 * Repair every dossier known to the remote index: garbage-collect objects
 * left orphaned by aborted/failed backups.
 */
export async function repairVault(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
): Promise<VaultRepairResult> {
  const entries = await listRemoteDossiers(adapter, crypto);
  let removed = 0;
  for (const entry of entries) {
    const r = await repairByHash(entry.dossierHash, adapter, crypto);
    removed += r.removed;
  }
  return { dossiers: entries.length, removed };
}

/**
 * Delete EVERYTHING under the vault namespace on the remote: index,
 * vault-meta, every dossier's manifest and content-addressed objects.
 *
 * Used by the "forgot password" reset flow: the old backups are encrypted
 * with a VEK that can no longer be derived, so they are unrecoverable and
 * must be purged before a fresh vault (new salt/VEK) can reuse the same
 * content-addressed paths safely.
 *
 * Returns the number of objects deleted. Best-effort per object.
 */
export async function wipeVault(
  adapter: StorageAdapter,
  signal?: AbortSignal,
): Promise<number> {
  const all = await adapter.list('', signal);
  let deleted = 0;
  for (const path of all) {
    try {
      await adapter.delete(path, signal);
      deleted++;
    } catch {
      /* best-effort — retry across the rest, surface nothing per object */
    }
  }
  return deleted;
}
