// ─── Retention Service ───────────────────────────────────────
//
// Enforces retention policy: limits the number of snapshots per
// dossier and garbage-collects orphaned chunks on the backend.

import {
  DEFAULT_MAX_FULL_SNAPSHOTS,
  DEFAULT_MAX_INCREMENTALS_PER_FULL,
  SNAPSHOTS_DIR,
} from '../constants.ts';
import { updateManifest } from './manifestService.ts';
import type { StorageAdapter } from '../storage/storageAdapter.ts';
import type { CryptoProvider } from '../types/events.ts';
import type { SnapshotEntry } from '../types/manifest.ts';
import { snapshotRefPaths } from '../types/manifest.ts';

export interface RetentionPolicy {
  maxFullSnapshots: number;
  maxIncrementalsPerFull: number;
}

const DEFAULT_POLICY: RetentionPolicy = {
  maxFullSnapshots: DEFAULT_MAX_FULL_SNAPSHOTS,
  maxIncrementalsPerFull: DEFAULT_MAX_INCREMENTALS_PER_FULL,
};

/**
 * Apply retention policy to a dossier's manifest.
 * Removes excess snapshots and garbage-collects their chunks.
 *
 * Returns the number of snapshots removed.
 */
export async function applyRetention(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  dossierHash: string,
  policy: RetentionPolicy = DEFAULT_POLICY,
): Promise<number> {
  // 1. Prune the manifest (atomic / merge-on-latest).
  let removed: SnapshotEntry[] = [];
  const updated = await updateManifest(adapter, crypto, dossierHash, (current) => {
    if (!current || current.snapshots.length === 0) return null;
    const { keep, remove } = selectSnapshotsToRemove(current.snapshots, policy);
    if (remove.length === 0) return null;
    removed = remove;
    return { ...current, snapshots: keep };
  });

  if (removed.length === 0) return 0;

  // 2. Garbage-collect objects only referenced by removed snapshots, based on
  // the committed (kept) manifest — safe if a concurrent backup kept one.
  const keptPaths = new Set((updated?.snapshots ?? []).flatMap(snapshotRefPaths));
  const orphanedPaths: string[] = [];
  for (const snap of removed) {
    for (const path of snapshotRefPaths(snap)) {
      if (!keptPaths.has(path)) orphanedPaths.push(path);
    }
  }
  await deleteFiles(adapter, orphanedPaths);

  // 3. Delete legacy snapshot directories (v1 chunks lived under snapshots/<id>).
  for (const snap of removed) {
    const dir = `${dossierHash}/${SNAPSHOTS_DIR}/${snap.snapshotId}`;
    try {
      await deleteFiles(adapter, await adapter.list(dir));
    } catch {
      // Directory may already be empty or gone
    }
  }

  return removed.length;
}

/**
 * Partition snapshots into keep and remove sets based on the policy.
 */
export function selectSnapshotsToRemove(
  snapshots: SnapshotEntry[],
  policy: RetentionPolicy,
): { keep: SnapshotEntry[]; remove: SnapshotEntry[] } {
  // Group by: full snapshots and their children
  const fulls: SnapshotEntry[] = [];
  const incrementalsByParent = new Map<string, SnapshotEntry[]>();

  for (const snap of snapshots) {
    if (snap.type === 'full') {
      fulls.push(snap);
    } else if (snap.parentSnapshotId) {
      const list = incrementalsByParent.get(snap.parentSnapshotId) ?? [];
      list.push(snap);
      incrementalsByParent.set(snap.parentSnapshotId, list);
    }
  }

  // Sort full snapshots newest-first
  fulls.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  const keep: SnapshotEntry[] = [];
  const remove: SnapshotEntry[] = [];

  for (let i = 0; i < fulls.length; i++) {
    const full = fulls[i];
    const incrementals = incrementalsByParent.get(full.snapshotId) ?? [];

    // Sort incrementals newest-first
    incrementals.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    if (i < policy.maxFullSnapshots) {
      // Keep this full snapshot
      keep.push(full);

      // Keep only maxIncrementalsPerFull most recent incrementals
      for (let j = 0; j < incrementals.length; j++) {
        if (j < policy.maxIncrementalsPerFull) {
          keep.push(incrementals[j]);
        } else {
          remove.push(incrementals[j]);
        }
      }
    } else {
      // Remove this full snapshot and ALL its incrementals
      remove.push(full);
      remove.push(...incrementals);
    }
  }

  return { keep, remove };
}

// ─── Helpers ─────────────────────────────────────────────────

async function deleteFiles(adapter: StorageAdapter, paths: string[]): Promise<void> {
  for (const path of paths) {
    try {
      await adapter.delete(path);
    } catch {
      // Best-effort cleanup — log but don't fail
    }
  }
}
