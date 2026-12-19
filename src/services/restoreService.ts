// ─── Restore Service ─────────────────────────────────────────
//
// Orchestrates restore: download → decrypt → reassemble → import.

import { getHostAPI } from '../hostAPI.ts';
import {
  PLUGIN_ID,
  MANIFEST_FILENAME,
  MAX_PARALLEL_DOWNLOADS,
  MAX_PARALLEL_LARGE_TRANSFERS,
  LARGE_OBJECT_BYTES,
  WHOLE_BLOB_PATH,
} from '../constants.ts';
import { reassembleChunks, computeChunkHash } from '../snapshot/chunker.ts';
import { computeBlobHash, buildZip } from '../snapshot/zipUtils.ts';
import { runPool, runSizedPool } from '../utils/pool.ts';
import { sha256Hex } from '../utils/hash.ts';
import { loadRemoteIndex, saveRemoteIndex } from './indexService.ts';
import { whileRestoring } from './restoreGuard.ts';
import type { StorageAdapter } from '../storage/storageAdapter.ts';
import type { CryptoProvider, RestoreResult, ConflictInfo } from '../types/events.ts';
import type { RemoteManifest, RemoteIndexEntry, SnapshotEntry } from '../types/manifest.ts';

/**
 * List all backed-up dossiers from the remote index.
 */
export async function listRemoteDossiers(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
): Promise<RemoteIndexEntry[]> {
  const index = await loadRemoteIndex(adapter, crypto);
  if (!index) return [];

  // Self-healing: verify each entry's manifest still exists on the backend.
  // Entries whose data was deleted (or never fully uploaded) are removed.
  // Checks run with bounded concurrency: one HEAD per dossier in series made
  // the restore picker wait N round-trips before showing anything.
  const present = await runPool(index.entries, MAX_PARALLEL_DOWNLOADS, async (entry) => {
    try {
      return await adapter.exists(`${entry.dossierHash}/${MANIFEST_FILENAME}`);
    } catch {
      return true; // Network error — keep entry, don't remove
    }
  });
  const valid = index.entries.filter((_, i) => present[i]);
  let dirty = valid.length !== index.entries.length; // stale entries — manifest is gone

  // Deduplicate: if multiple entries share the same dossierName,
  // keep only the most recent (by lastBackupAt). This cleans up
  // orphaned entries from pre-fix restore cycles.
  const byName = new Map<string, RemoteIndexEntry>();
  const unique: RemoteIndexEntry[] = [];
  for (const entry of valid) {
    const existing = byName.get(entry.dossierName);
    if (!existing) {
      byName.set(entry.dossierName, entry);
      unique.push(entry);
    } else if (entry.lastBackupAt > existing.lastBackupAt) {
      // Replace older entry with newer one
      dirty = true;
      const idx = unique.indexOf(existing);
      unique[idx] = entry;
      byName.set(entry.dossierName, entry);
    } else {
      dirty = true; // Older duplicate, skip
    }
  }

  // Persist the cleaned index if anything changed
  if (dirty) {
    try {
      await saveRemoteIndex(adapter, { ...index, entries: unique }, crypto);
    } catch { /* non-critical */ }
  }

  return unique;
}

/**
 * Load the manifest for a specific dossier.
 */
export async function loadDossierManifest(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  dossierHash: string,
): Promise<RemoteManifest | null> {
  const path = `${dossierHash}/${MANIFEST_FILENAME}`;
  const exists = await adapter.exists(path);
  if (!exists) return null;

  const encrypted = await adapter.get(path);
  const decrypted = await crypto.decrypt(encrypted);
  const json = new TextDecoder().decode(decrypted);
  return JSON.parse(json) as RemoteManifest;
}

/**
 * Check for conflicts before restoring.
 */
export async function detectConflict(
  entry: RemoteIndexEntry,
): Promise<ConflictInfo | null> {
  const api = getHostAPI();

  try {
    const allDossiers = await api.repositories.dossierRepository.getAll();
    // Match by ID first, then by exact name
    const local = allDossiers.find((d: any) => d.id === entry.realDossierId)
      || allDossiers.find((d: any) => d.name === entry.dossierName);

    if (!local) return null; // No conflict — dossier doesn't exist locally

    // Compare instants, not values: ZN's `updatedAt` is a Date while
    // `lastBackupAt` is an ISO string (a string/Date `>` is always false).
    const localChange = local.updatedAt || local.createdAt;
    const localMs = localChange ? new Date(localChange).getTime() : NaN;
    const remoteMs = new Date(entry.lastBackupAt).getTime();

    return {
      localDossierId: local.id,
      localName: local.name || local.label || 'Unknown',
      localUpdatedAt: Number.isNaN(localMs) ? '' : new Date(localMs).toISOString(),
      remoteBackupAt: entry.lastBackupAt,
      recommendation: Number.isNaN(localMs) || remoteMs > localMs ? 'overwrite' : 'copy',
    };
  } catch {
    return null; // Unable to check — treat as no conflict
  }
}

/**
 * Perform a restore from a remote snapshot.
 */
export async function performRestore(
  entry: RemoteIndexEntry,
  snapshotId: string | null,
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  options: { suffix?: string; targetDossierId?: string } = {},
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal,
): Promise<RestoreResult> {
  // The auto-backup waits meanwhile (services/restoreGuard.ts)
  return whileRestoring(() => restore(entry, snapshotId, adapter, crypto, options, onProgress, signal));
}

async function restore(
  entry: RemoteIndexEntry,
  snapshotId: string | null,
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  options: { suffix?: string; targetDossierId?: string },
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal,
): Promise<RestoreResult> {
  const api = getHostAPI();

  try {
    // 1. Load manifest
    onProgress?.(5, 'Loading manifest...');
    checkAborted(signal);
    const manifest = await loadDossierManifest(adapter, crypto, entry.dossierHash);
    if (!manifest || manifest.snapshots.length === 0) {
      return makeError('No snapshots found for this dossier');
    }

    // 2. Find snapshot
    let snapshot: SnapshotEntry;
    if (snapshotId) {
      const found = manifest.snapshots.find(s => s.snapshotId === snapshotId);
      if (!found) return makeError(`Snapshot ${snapshotId} not found`);
      snapshot = found;
    } else {
      // Latest snapshot
      snapshot = manifest.snapshots[manifest.snapshots.length - 1];
    }

    // 3. Reconstruct the export blob.
    //    v2 snapshots are content-addressed (self-describing file set);
    //    legacy v1 snapshots use the parent chain + fixed-size chunks.
    onProgress?.(10, 'Downloading...');
    let blob: Blob;
    let exact: boolean; // true when byte-identical to the original export
    if (snapshot.files && snapshot.files.length > 0) {
      const r = await reconstructFromFiles(snapshot, adapter, crypto, onProgress, signal);
      blob = r.blob;
      exact = r.exact;
    } else {
      blob = await reconstructFromChunks(manifest, snapshot, adapter, crypto, onProgress, signal);
      exact = true;
    }

    // 3b. End-to-end integrity for byte-identical reconstructions (whole-blob /
    //     legacy chunks). For rebuilt zips, per-entry content hashes were already
    //     verified during download; the whole-blob checksum differs after a
    //     rebuild and so does not apply.
    if (exact) {
      if (snapshot.blobSize != null && blob.size !== snapshot.blobSize) {
        return makeError(
          `Integrity check failed: size mismatch (got ${blob.size}, expected ${snapshot.blobSize})`,
        );
      }
      if (snapshot.blobHash) {
        const actualHash = await computeBlobHash(blob);
        if (actualHash !== snapshot.blobHash) {
          return makeError('Integrity check failed: restored data does not match backup checksum');
        }
      }
    }

    // 7. Import into ZN
    onProgress?.(90, 'Importing dossier...');
    checkAborted(signal);

    const importResult = await api.services.importDossier(blob, {
      suffix: options.suffix,
      targetDossierId: options.targetDossierId,
      replace: !!options.targetDossierId,
    });

    // 8. Update local state
    onProgress?.(98, 'Finalizing...');
    if (importResult.success) {
      // Save backup state for the restored dossier
      await api.pluginData.set(PLUGIN_ID, importResult.dossierId, 'backup-state', {
        status: 'idle',
        lastBackupAt: snapshot.timestamp,
        lastError: null,
        progress: 100,
        currentOperation: null,
      });

      // Rename dossier to original name (importDossier uses a default)
      try {
        const store = api.stores.useDossierStore.getState();
        const dossierName = entry.dossierName + (options.suffix ?? '');
        await store.updateDossier(importResult.dossierId, { name: dossierName });
      } catch { /* non-critical */ }

      // Refresh dossier list so UI updates
      try {
        await api.stores.useDossierStore.getState().loadDossiers();
      } catch { /* non-critical */ }

      // The dossier now holds what its latest backup holds: mark it so, or the
      // rename above (updatedAt) and the DataLake load (ZN v3 lakeChangedAt)
      // make it look changed and the auto-backup uploads it again. Only the same
      // dossier (same id, so same remote entry) from its latest snapshot: a copy,
      // a dossier imported under a new id or an older snapshot still needs a backup.
      const latest = manifest.snapshots[manifest.snapshots.length - 1];
      if (importResult.dossierId === entry.realDossierId && snapshot.snapshotId === latest.snapshotId) {
        await api.pluginData.set(PLUGIN_ID, importResult.dossierId, 'backup-state', {
          status: 'idle',
          lastBackupAt: new Date().toISOString(),
          lastError: null,
          progress: 100,
          currentOperation: null,
        });
      }

      // For non-overwrite restores (deleted dossier, no conflict), the import
      // creates a new dossier with a new ID. Mark the old hash so the next
      // backup can clean the stale index entry.
      if (!options.suffix && !options.targetDossierId) {
        try {
          await api.pluginData.set(PLUGIN_ID, importResult.dossierId, 'restored-from', [entry.dossierHash]);
        } catch { /* non-critical */ }
      }
    }

    onProgress?.(100, 'Complete');

    return {
      success: importResult.success,
      dossierId: importResult.dossierId,
      elementsImported: importResult.elementsImported,
      linksImported: importResult.linksImported,
      assetsImported: importResult.assetsImported,
      errors: importResult.errors,
      warnings: importResult.warnings,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return makeError(message);
  }
}

// ─── Reconstruction ──────────────────────────────────────────

/**
 * Reconstruct the export blob from a v2 content-addressed snapshot.
 * Each object is verified against its content hash (entryHash) after
 * decryption. Returns `exact: true` only when the result is byte-identical
 * to the original export (whole-blob fallback); a rebuilt zip is not.
 */
async function reconstructFromFiles(
  snapshot: SnapshotEntry,
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal,
): Promise<{ blob: Blob; exact: boolean }> {
  const files = [...(snapshot.files ?? [])].sort((a, b) => a.order - b.order);
  const decoded: Array<{ order: number; name: string; data: ArrayBuffer }> = [];
  let done = 0;

  try {
    await runSizedPool(files, f => f.encSize, LARGE_OBJECT_BYTES,
      MAX_PARALLEL_DOWNLOADS, MAX_PARALLEL_LARGE_TRANSFERS, async (f) => {
      checkAborted(signal);
      const encrypted = await adapter.get(f.path, signal);
      const decrypted = await crypto.decrypt(encrypted);
      // Per-object integrity: entryHash is the SHA-256 of the plaintext entry.
      const actual = await sha256Hex(decrypted);
      if (actual !== f.entryHash) {
        throw new Error(`Object integrity check failed for ${f.pathInZip}`);
      }
      decoded.push({ order: f.order, name: f.pathInZip, data: decrypted });
      done++;
      onProgress?.(10 + Math.round((done / Math.max(files.length, 1)) * 75), `Downloaded ${done}/${files.length} objects`);
    });
  } catch (err) {
    checkAborted(signal); // report a cancel as such, not as a storage error
    throw err;
  }

  decoded.sort((a, b) => a.order - b.order);

  // Whole-blob fallback: the export was not a parseable zip — the single
  // object IS the blob, byte-identical.
  if (decoded.length === 1 && decoded[0].name === WHOLE_BLOB_PATH) {
    return { blob: new Blob([decoded[0].data as BlobPart]), exact: true };
  }

  // Rebuild a DEFLATE zip from the entries (not byte-identical to the original).
  const blob = await buildZip(decoded.map(d => ({ name: d.name, data: new Uint8Array(d.data) })));
  return { blob, exact: false };
}

/**
 * Reconstruct the export blob from a legacy v1 chunk-based snapshot,
 * walking the parent chain and verifying each chunk against its id.
 */
async function reconstructFromChunks(
  manifest: RemoteManifest,
  snapshot: SnapshotEntry,
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const snapshotsToRestore = resolveSnapshotChain(manifest, snapshot);

  const allChunks = new Map<string, { path: string; order: number }>();
  for (const snap of snapshotsToRestore) {
    for (const chunk of snap.chunks) {
      allChunks.set(chunk.chunkId, { path: chunk.path, order: chunk.order });
    }
  }

  const totalChunks = allChunks.size;
  const decryptedChunks: Array<{ order: number; data: ArrayBuffer }> = [];
  let downloaded = 0;

  const entries = Array.from(allChunks.entries());
  try {
    // v1 chunks are up to CHUNK_SIZE each: keep the large-object concurrency.
    await runPool(entries, MAX_PARALLEL_LARGE_TRANSFERS, async ([chunkId, { path, order }]) => {
      checkAborted(signal);
      const encrypted = await adapter.get(path, signal);
      const actualId = await computeChunkHash(encrypted);
      if (actualId !== chunkId) {
        throw new Error(`Chunk integrity check failed for ${path}`);
      }
      const decrypted = await crypto.decrypt(encrypted);
      decryptedChunks.push({ order, data: decrypted });
      downloaded++;
      onProgress?.(10 + Math.round((downloaded / Math.max(totalChunks, 1)) * 75), `Downloaded ${downloaded}/${totalChunks} chunks`);
    });
  } catch (err) {
    checkAborted(signal); // report a cancel as such, not as a storage error
    throw err;
  }

  decryptedChunks.sort((a, b) => a.order - b.order);
  return reassembleChunks(decryptedChunks.map(c => c.data));
}

// ─── Helpers ─────────────────────────────────────────────────

/**
 * Resolve the chain of snapshots needed for restore.
 * For incremental snapshots, walks up to the full parent.
 * Returns snapshots in order: [full, incremental1, incremental2, ...]
 */
function resolveSnapshotChain(
  manifest: RemoteManifest,
  target: SnapshotEntry,
): SnapshotEntry[] {
  const chain: SnapshotEntry[] = [target];

  let current = target;
  while (current.type === 'incremental' && current.parentSnapshotId) {
    const parent = manifest.snapshots.find(s => s.snapshotId === current.parentSnapshotId);
    if (!parent) break;
    chain.unshift(parent);
    current = parent;
  }

  return chain;
}

function makeError(message: string): RestoreResult {
  return {
    success: false,
    dossierId: '',
    elementsImported: 0,
    linksImported: 0,
    assetsImported: 0,
    errors: [message],
    warnings: [],
  };
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Restore cancelled');
  }
}
