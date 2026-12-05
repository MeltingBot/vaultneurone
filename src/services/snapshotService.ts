// ─── Snapshot Service ────────────────────────────────────────
//
// Delete a snapshot and garbage-collect its now-unreferenced objects.

import { updateRemoteIndex, addOrUpdateEntry, hashDossierId } from './indexService.ts';
import { updateManifest } from './manifestService.ts';
import { snapshotRefPaths } from '../types/manifest.ts';
import type { StorageAdapter } from '../storage/storageAdapter.ts';
import type { CryptoProvider } from '../types/events.ts';

/**
 * Delete a snapshot and the objects exclusive to it.
 *
 * The manifest is updated with optimistic concurrency (merges onto the latest
 * version), so a concurrent backup can't resurrect the deleted snapshot.
 * Objects are deleted AFTER the manifest is committed, and only those no
 * longer referenced by any remaining snapshot — safe even if a concurrent
 * backup re-added one of them.
 */
export async function deleteSnapshot(
  dossierId: string,
  snapshotId: string,
  adapter: StorageAdapter,
  crypto: CryptoProvider,
): Promise<void> {
  const dossierHash = await hashDossierId(dossierId);

  // 1. Remove the snapshot from the manifest (atomic / merge-on-latest).
  let targetPaths: string[] = [];
  let removed = false;
  const updated = await updateManifest(adapter, crypto, dossierHash, (current) => {
    if (!current) return null; // nothing to delete
    const target = current.snapshots.find(s => s.snapshotId === snapshotId);
    if (!target) return null; // already gone
    targetPaths = snapshotRefPaths(target);
    removed = true;
    return { ...current, snapshots: current.snapshots.filter(s => s.snapshotId !== snapshotId) };
  });

  if (!removed) return;

  // 2. Garbage-collect objects of the deleted snapshot that no remaining
  //    snapshot references (covers a concurrent backup re-adding one).
  const stillReferenced = new Set((updated?.snapshots ?? []).flatMap(snapshotRefPaths));
  const orphans = targetPaths.filter(p => !stillReferenced.has(p));
  await Promise.all(orphans.map(p => adapter.delete(p).catch(() => { /* ignore missing */ })));

  // 3. Update the remote index (snapshot count + lastBackupAt) — merge-on-latest.
  const remaining = updated?.snapshots ?? [];
  const lastTimestamp = remaining[remaining.length - 1]?.timestamp;
  await updateRemoteIndex(adapter, crypto, updated?.vaultId ?? '', (idx) => {
    const entry = idx.entries.find(e => e.dossierHash === dossierHash);
    if (!entry) return idx;
    return addOrUpdateEntry(idx, {
      ...entry,
      snapshotCount: remaining.length,
      lastBackupAt: lastTimestamp ?? entry.lastBackupAt,
    });
  });
}
