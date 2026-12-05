// ─── Manifest Service ────────────────────────────────────────
//
// Centralized load/save of the per-dossier encrypted manifest, plus a
// read-modify-write helper with optimistic concurrency.
//
// The manifest is mutated by three independent operations (backup append,
// snapshot delete, retention prune) that may run concurrently — two tabs,
// two machines, or a backup in flight during a delete. Without coordination,
// the last writer clobbers the others (e.g. a stale backup re-adds a
// just-deleted snapshot). `updateManifest` always re-loads the latest
// manifest inside the mutation, so each change merges onto whatever others
// have already persisted.

import { MANIFEST_FILENAME } from '../constants.ts';
import type { StorageAdapter } from '../storage/storageAdapter.ts';
import type { CryptoProvider } from '../types/events.ts';
import type { RemoteManifest } from '../types/manifest.ts';

function manifestPath(dossierHash: string): string {
  return `${dossierHash}/${MANIFEST_FILENAME}`;
}

/** Load and decrypt a dossier manifest. Returns null if none exists. */
export async function loadManifest(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  dossierHash: string,
): Promise<RemoteManifest | null> {
  const path = manifestPath(dossierHash);
  if (!(await adapter.exists(path))) return null;
  const encrypted = await adapter.get(path);
  const decrypted = await crypto.decrypt(encrypted);
  return JSON.parse(new TextDecoder().decode(decrypted)) as RemoteManifest;
}

/** Encrypt and save a dossier manifest. */
export async function saveManifest(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  dossierHash: string,
  manifest: RemoteManifest,
): Promise<void> {
  const plaintext = new TextEncoder().encode(JSON.stringify(manifest)).buffer as ArrayBuffer;
  const encrypted = await crypto.encrypt(plaintext);
  await adapter.put(manifestPath(dossierHash), encrypted);
}

/**
 * Read-modify-write a manifest with optimistic concurrency.
 *
 * `mutate` receives the freshly loaded manifest (or null if none exists) and
 * returns the new manifest, or `null` to signal a no-op (nothing to write —
 * e.g. deleting a snapshot that is already gone). It MUST be expressible as a
 * pure function of the current state (append / remove / prune) so it can be
 * safely re-applied on a newer version. `mutate` may throw to abort (e.g.
 * snapshot limit reached); the error propagates and nothing is written.
 *
 * Generic object stores have no atomic compare-and-swap, so after writing we
 * re-read the revision; if a concurrent writer won the race we retry on top
 * of their version. The final attempt is a best-effort merge-write.
 *
 * Returns the written manifest, or the unchanged current one on a no-op.
 */
export async function updateManifest(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  dossierHash: string,
  mutate: (current: RemoteManifest | null) => RemoteManifest | null,
  maxRetries = 3,
): Promise<RemoteManifest | null> {
  let next: RemoteManifest | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const current = await loadManifest(adapter, crypto, dossierHash);
    const result = mutate(current);
    if (result === null) return current; // no-op

    next = result;
    next.revision = (current?.revision ?? 0) + 1;
    await saveManifest(adapter, crypto, dossierHash, next);

    if (attempt === maxRetries) break; // best-effort final write

    const after = await loadManifest(adapter, crypto, dossierHash);
    if ((after?.revision ?? 0) === next.revision) return next;
  }

  return next;
}
