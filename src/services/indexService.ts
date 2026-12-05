// ─── Index Service ───────────────────────────────────────────
//
// Manages the encrypted remote index (index.enc).
// The index maps dossier IDs to their opaque hashes on the backend.

import { INDEX_FILENAME, VAULT_META_FILENAME } from '../constants.ts';
import { sha256String } from '../utils/hash.ts';
import type { StorageAdapter } from '../storage/storageAdapter.ts';
import type { CryptoProvider } from '../types/events.ts';
import type { RemoteIndex, RemoteIndexEntry } from '../types/manifest.ts';

/**
 * Load and decrypt the remote index. Returns null if not found.
 */
export async function loadRemoteIndex(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
): Promise<RemoteIndex | null> {
  const indexExists = await adapter.exists(INDEX_FILENAME);
  if (!indexExists) return null;

  const encrypted = await adapter.get(INDEX_FILENAME);
  const decrypted = await crypto.decrypt(encrypted);
  const json = new TextDecoder().decode(decrypted);
  return JSON.parse(json) as RemoteIndex;
}

/**
 * Encrypt and save the remote index.
 */
export async function saveRemoteIndex(
  adapter: StorageAdapter,
  index: RemoteIndex,
  crypto: CryptoProvider,
): Promise<void> {
  const json = JSON.stringify(index);
  const plaintext = new TextEncoder().encode(json).buffer as ArrayBuffer;
  const encrypted = await crypto.encrypt(plaintext);
  await adapter.put(INDEX_FILENAME, encrypted);
}

/**
 * Add or update an entry in the index.
 * Returns a new RemoteIndex (immutable pattern).
 */
export function addOrUpdateEntry(
  index: RemoteIndex,
  entry: RemoteIndexEntry,
): RemoteIndex {
  const existing = index.entries.findIndex(e => e.dossierHash === entry.dossierHash);
  const entries = [...index.entries];

  if (existing >= 0) {
    entries[existing] = entry;
  } else {
    entries.push(entry);
  }

  return { ...index, entries };
}

/**
 * Remove an entry from the index by dossier hash.
 */
export function removeEntry(
  index: RemoteIndex,
  dossierHash: string,
): RemoteIndex {
  return {
    ...index,
    entries: index.entries.filter(e => e.dossierHash !== dossierHash),
  };
}

/**
 * Read-modify-write the remote index with optimistic concurrency.
 *
 * The mutator always runs on a FRESHLY loaded index, so it merges its change
 * onto whatever other writers have already persisted (never clobbering their
 * entries). After writing, the revision is re-read; if a concurrent writer
 * won the race, we retry on top of their version. Generic object stores offer
 * no atomic compare-and-swap, so this shrinks — but cannot fully eliminate —
 * the lost-update window; the final attempt is a best-effort merge-write.
 */
export async function updateRemoteIndex(
  adapter: StorageAdapter,
  crypto: CryptoProvider,
  vaultId: string,
  mutate: (index: RemoteIndex) => RemoteIndex,
  maxRetries = 3,
): Promise<RemoteIndex> {
  let next: RemoteIndex | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const current = (await loadRemoteIndex(adapter, crypto)) ?? createEmptyIndex(vaultId);
    const baseRev = current.revision ?? 0;

    next = mutate(current);
    next.revision = baseRev + 1;
    await saveRemoteIndex(adapter, next, crypto);

    if (attempt === maxRetries) break; // best-effort final write

    // Verify our write survived; if a concurrent writer clobbered it, retry.
    const after = await loadRemoteIndex(adapter, crypto);
    if ((after?.revision ?? 0) === next.revision) return next;
  }

  return next!;
}

/**
 * Hash a dossier ID to an opaque identifier for the backend.
 */
export async function hashDossierId(dossierId: string): Promise<string> {
  return sha256String(dossierId);
}

/**
 * Create a fresh empty index.
 */
export function createEmptyIndex(vaultId: string): RemoteIndex {
  return {
    version: '1.0.0',
    vaultId,
    entries: [],
  };
}

// ─── Vault Meta (non-encrypted) ─────────────────────────────
// Stored in plaintext on the remote so any machine with the
// password can derive the same VEK.

export interface VaultMeta {
  version: '1.0.0';
  vaultId: string;
  encryptionMode: 'dek' | 'standalone';
  /** Base64-encoded salt (standalone mode only) */
  vekSalt?: string;
  // Note: vekCheck is NOT stored on the remote — password verification
  // is done by attempting to decrypt index.enc (AES-GCM auth tag).

  /** DEK recovery metadata (DEK mode only).
   *  Allows the standalone recovery tool to decrypt backups using
   *  the ZN master password without needing ZeroNeurone installed.
   *  See doc/spec-zn-recovery-meta.md. */
  dekRecovery?: {
    salt: string;          // base64, 16 bytes — PBKDF2 salt
    encryptedDEK: string;  // base64 — DEK encrypted with KEK (AES-256-GCM)
    dekIV: string;         // base64, 12 bytes — IV for DEK encryption
    version: number;       // 1 = 100k iter, 2 = 600k iter
  };
}

/**
 * Load vault-meta.json from the remote. Returns null if not found.
 */
export async function loadVaultMeta(
  adapter: StorageAdapter,
): Promise<VaultMeta | null> {
  const exists = await adapter.exists(VAULT_META_FILENAME);
  if (!exists) return null;

  const data = await adapter.get(VAULT_META_FILENAME);
  const json = new TextDecoder().decode(data);
  return JSON.parse(json) as VaultMeta;
}

/**
 * Save vault-meta.json to the remote (plaintext).
 */
export async function saveVaultMeta(
  adapter: StorageAdapter,
  meta: VaultMeta,
): Promise<void> {
  const json = JSON.stringify(meta);
  const data = new TextEncoder().encode(json).buffer as ArrayBuffer;
  await adapter.put(VAULT_META_FILENAME, data);
}
