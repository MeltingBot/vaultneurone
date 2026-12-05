// ─── Backup Service ──────────────────────────────────────────
//
// Orchestrates backup with content-addressed (CAS) deduplication:
// export → split into ZIP entries → upload only entries whose
// encrypted object is not already on the backend → write a
// self-describing snapshot listing the complete file set.

import { getHostAPI } from '../hostAPI.ts';
import {
  PLUGIN_ID,
  OBJECTS_DIR,
  WHOLE_BLOB_PATH,
  MAX_PARALLEL_UPLOADS,
  MAX_PARALLEL_LARGE_TRANSFERS,
  LARGE_OBJECT_BYTES,
} from '../constants.ts';
import { computeBlobHash, parseZipEntries } from '../snapshot/zipUtils.ts';
import { sha256Hex } from '../utils/hash.ts';
import { runPool, runSizedPool } from '../utils/pool.ts';
import { loadManifest, updateManifest } from './manifestService.ts';
import {
  updateRemoteIndex,
  addOrUpdateEntry,
  removeEntry,
  hashDossierId,
} from './indexService.ts';
import type { StorageAdapter } from '../storage/storageAdapter.ts';
import type { CryptoProvider, BackupResult } from '../types/events.ts';
import type { RemoteManifest, SnapshotEntry, FileRef, RemoteIndexEntry } from '../types/manifest.ts';

/** Above this many candidates, a failed listing is not replaced by HEADs. */
const EXISTS_FALLBACK_MAX = 50;

/** A ZIP entry resolved to its content address and object path. */
interface ResolvedEntry {
  pathInZip: string;
  entryHash: string;
  objectPath: string;
  data: ArrayBuffer;
  order: number;
}

/**
 * Perform a backup of a dossier using content-addressed dedup.
 * The first backup (or a backup with no parent) is a 'full'; subsequent
 * ones are 'incremental' and only upload objects not already present.
 */
export async function performBackup(
  dossierId: string,
  dossierName: string,
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  vaultId: string,
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal,
): Promise<BackupResult> {
  const startTime = Date.now();
  const api = getHostAPI();
  const snapshotId = api.generateUUID();

  try {
    // 1. Export dossier as a ZIP blob
    onProgress?.(5, 'Exporting dossier...');
    checkAborted(signal);
    const blob = await api.services.exportDossier(dossierId);
    const blobHash = await computeBlobHash(blob);
    const blobSize = blob.size;
    const buffer = await blob.arrayBuffer();

    const dossierHash = await hashDossierId(dossierId);
    const objectDir = `${dossierHash}/${OBJECTS_DIR}`;

    // 2. Resolve the blob into content-addressed entries.
    // ZN exports are STORE zips; if parsing yields nothing, fall back to
    // storing the whole blob as a single object (robustness for non-zip).
    onProgress?.(10, 'Analyzing changes...');
    const zipEntries = await parseZipEntries(buffer);
    const resolved: ResolvedEntry[] = [];
    if (zipEntries.length > 0) {
      let order = 0;
      for (const e of zipEntries) {
        const entryHash = await sha256Hex(e.data);
        resolved.push({
          pathInZip: e.name,
          entryHash,
          objectPath: `${objectDir}/${entryHash}.enc`,
          data: toArrayBuffer(e.data),
          order: order++,
        });
      }
    } else {
      resolved.push({
        pathInZip: WHOLE_BLOB_PATH,
        entryHash: blobHash,
        objectPath: `${objectDir}/${blobHash}.enc`,
        data: buffer,
        order: 0,
      });
    }

    // 3. Load manifest
    let manifest = await loadManifest(adapter, crypto, dossierHash);

    // Objects already referenced by existing snapshots are known-present;
    // remember their encrypted size to avoid extra round-trips.
    const knownSize = new Map<string, number>();
    if (manifest) {
      for (const s of manifest.snapshots) {
        for (const f of s.files ?? []) knownSize.set(f.entryHash, f.encSize);
      }
    }

    // 4. Determine which unique objects must be uploaded
    const uniqueHashes = new Map<string, ResolvedEntry>();
    for (const r of resolved) if (!uniqueHashes.has(r.entryHash)) uniqueHashes.set(r.entryHash, r);

    const unknown = [...uniqueHashes.values()].filter(r => !knownSize.has(r.entryHash));

    // Objects not referenced by any snapshot may still be on the backend
    // (e.g. a cancelled backup). One listing of the objects directory
    // replaces a HEAD request per object.
    const present = await listPresentObjects(adapter, objectDir, unknown, signal);
    const toUpload = unknown.filter(r => !present.has(r.objectPath));
    const toSize = unknown.filter(r => present.has(r.objectPath));

    try {
      // Sizes of already-present objects (resumed backups only).
      await runPool(toSize, MAX_PARALLEL_UPLOADS, async (r) => {
        checkAborted(signal);
        knownSize.set(r.entryHash, await adapter.getSize(r.objectPath, signal));
      });

      // 5. Encrypt + upload missing objects with a sliding window
      onProgress?.(15, 'Uploading…');
      let done = 0;
      await runSizedPool(toUpload, r => r.data.byteLength, LARGE_OBJECT_BYTES,
        MAX_PARALLEL_UPLOADS, MAX_PARALLEL_LARGE_TRANSFERS, async (r) => {
        checkAborted(signal);
        const encrypted = await crypto.encrypt(r.data);
        await adapter.put(r.objectPath, encrypted, signal);
        knownSize.set(r.entryHash, encrypted.byteLength);
        done++;
        const pct = 15 + Math.round((done / Math.max(toUpload.length, 1)) * 65);
        onProgress?.(pct, `Uploaded ${done}/${toUpload.length} objects`);
      });
    } catch (err) {
      checkAborted(signal); // report a cancel as such, not as a storage error
      throw err;
    }
    const uploaded = toUpload.length;

    // 6. Build the complete file set for this snapshot
    const files: FileRef[] = resolved.map(r => ({
      pathInZip: r.pathInZip,
      entryHash: r.entryHash,
      path: r.objectPath,
      encSize: knownSize.get(r.entryHash) ?? 0,
      order: r.order,
    }));
    const totalSize = files.reduce((sum, f) => sum + f.encSize, 0);
    const reused = uniqueHashes.size - toUpload.length;

    // 7. Build the snapshot entry and append it atomically.
    onProgress?.(85, 'Updating manifest...');
    checkAborted(signal);

    // Anchor incrementals to the most recent full snapshot (for retention
    // grouping). Computed from the early-loaded manifest — informational only.
    const lastFull = manifest ? [...manifest.snapshots].reverse().find(s => s.type === 'full') : undefined;
    const type: 'full' | 'incremental' = lastFull ? 'incremental' : 'full';

    const snapshotEntry: SnapshotEntry = {
      snapshotId,
      timestamp: new Date().toISOString(),
      type,
      parentSnapshotId: type === 'incremental' ? lastFull!.snapshotId : null,
      chunks: [],
      files,
      totalSize,
      blobHash,
      blobSize,
      metadata: { elementCount: 0, linkCount: 0, assetCount: 0 },
    };

    try {
      const store = api.stores.useDossierStore.getState();
      if (store.currentDossier?.id === dossierId) {
        snapshotEntry.metadata.elementCount = store.elements?.length ?? 0;
        snapshotEntry.metadata.linkCount = store.links?.length ?? 0;
        snapshotEntry.metadata.assetCount = store.assets?.length ?? 0;
      }
    } catch { /* metadata is informational only */ }

    // Append onto the LATEST manifest (optimistic concurrency): a concurrent
    // delete or backup can't be clobbered. The free-tier limit is enforced
    // against the latest snapshot count.
    const updated = await updateManifest(adapter, crypto, dossierHash, (current) => {
      const m: RemoteManifest = current ?? {
        version: '2.0.0', vaultId, dossierHash, createdAt: new Date().toISOString(), snapshots: [],
      };
      return { ...m, version: '2.0.0', snapshots: [...m.snapshots, snapshotEntry] };
    });

    // 8. Update the remote index (optimistic concurrency — merges onto the
    // latest version so concurrent backups from other tabs/machines can't
    // clobber each other's entries).
    onProgress?.(92, 'Updating index...');
    checkAborted(signal);

    const indexEntry: RemoteIndexEntry = {
      dossierHash,
      realDossierId: dossierId,
      dossierName,
      lastBackupAt: snapshotEntry.timestamp,
      snapshotCount: updated?.snapshots.length ?? 0,
    };

    // Stale entries left by a previous restore of this dossier (different ID).
    let restoredFrom: string[] | null = null;
    try {
      restoredFrom = await api.pluginData.get(PLUGIN_ID, dossierId, 'restored-from');
    } catch { /* non-critical */ }

    await updateRemoteIndex(adapter, crypto, vaultId, (idx) => {
      let next = addOrUpdateEntry(idx, indexEntry);
      if (restoredFrom && Array.isArray(restoredFrom)) {
        for (const oldHash of restoredFrom) {
          if (oldHash !== dossierHash) next = removeEntry(next, oldHash);
        }
      }
      return next;
    });

    if (restoredFrom && Array.isArray(restoredFrom)) {
      try { await api.pluginData.remove(PLUGIN_ID, dossierId, 'restored-from'); } catch { /* non-critical */ }
    }

    // 9. Update local backup state
    onProgress?.(97, 'Finalizing...');
    const completedAt = new Date().toISOString();
    const prevState = (await api.pluginData.get(PLUGIN_ID, dossierId, 'backup-state')) as
      | { lastFullAt?: string }
      | undefined;
    await api.pluginData.set(PLUGIN_ID, dossierId, 'backup-state', {
      status: 'idle',
      lastBackupAt: completedAt,
      lastError: null,
      progress: 100,
      currentOperation: null,
      lastSnapshotId: snapshotId,
      lastFullAt: type === 'full' ? completedAt : (prevState?.lastFullAt ?? completedAt),
      lastBlobHash: blobHash,
    });

    onProgress?.(100, 'Complete');

    return {
      success: true,
      snapshotId,
      chunksUploaded: uploaded,
      objectsUploaded: uploaded,
      objectsReused: reused,
      type,
      totalSize,
      duration: Date.now() - startTime,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error';
    try {
      await api.pluginData.set(PLUGIN_ID, dossierId, 'backup-state', {
        status: 'error',
        lastBackupAt: null,
        lastError: errorMessage,
        progress: 0,
        currentOperation: null,
      });
    } catch { /* ignore pluginData errors during error handling */ }

    return {
      success: false,
      snapshotId,
      chunksUploaded: 0,
      totalSize: 0,
      duration: Date.now() - startTime,
      error: errorMessage,
    };
  }
}

/**
 * Back-compat alias. The backup is now always content-addressed and
 * decides full vs incremental internally; callers need no changes.
 */
export const performFullBackup = performBackup;

/**
 * Paths of the given objects that already exist on the backend.
 * Uses a single listing of the objects directory; if listing fails (e.g. the
 * directory does not exist yet on WebDAV), falls back to per-object checks
 * when there are few of them, else assumes none are present — re-uploading
 * a content-addressed object is idempotent.
 */
async function listPresentObjects(
  adapter: StorageAdapter,
  objectDir: string,
  candidates: ResolvedEntry[],
  signal?: AbortSignal,
): Promise<Set<string>> {
  if (candidates.length === 0) return new Set();
  checkAborted(signal);
  try {
    return new Set(await adapter.list(objectDir, signal));
  } catch {
    if (candidates.length > EXISTS_FALLBACK_MAX) return new Set();
    const flags = await runPool(candidates, MAX_PARALLEL_UPLOADS, async (r) => {
      checkAborted(signal);
      return adapter.exists(r.objectPath, signal);
    });
    return new Set(candidates.filter((_, i) => flags[i]).map(r => r.objectPath));
  }
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Backup cancelled');
  }
}

/** Return a standalone ArrayBuffer for a typed-array view (copying if needed). */
function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  if (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength) {
    return u8.buffer as ArrayBuffer;
  }
  return u8.slice().buffer;
}
