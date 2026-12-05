// ─── Remote Manifest & Index Types ───────────────────────────

/** Encrypted remote index — maps dossier IDs to their opaque hashes. */
export interface RemoteIndex {
  version: '1.0.0';
  vaultId: string;
  entries: RemoteIndexEntry[];
  /**
   * Optimistic-concurrency counter, bumped on every write. Lets a writer
   * detect that another tab/machine modified the index in between and
   * re-merge instead of clobbering. Absent on legacy indexes (treated as 0).
   */
  revision?: number;
}

export interface RemoteIndexEntry {
  /** SHA-256 hash of the real dossier ID (opaque on backend) */
  dossierHash: string;
  /** Real dossier ID (only visible after decryption) */
  realDossierId: string;
  /** Human-readable dossier name (only visible after decryption) */
  dossierName: string;
  /** ISO 8601 */
  lastBackupAt: string;
  snapshotCount: number;
}

/** Per-dossier manifest stored on the backend (encrypted). */
export interface RemoteManifest {
  /** '1.0.0' = legacy chunk-based; '2.0.0' = content-addressed files. */
  version: '1.0.0' | '2.0.0';
  vaultId: string;
  dossierHash: string;
  createdAt: string;
  snapshots: SnapshotEntry[];
  /**
   * Optimistic-concurrency counter, bumped on every write. Lets a writer
   * detect a concurrent modification (other tab/machine, or a backup in
   * flight during a delete) and re-merge instead of clobbering. Absent on
   * legacy manifests (treated as 0).
   */
  revision?: number;
}

export interface SnapshotEntry {
  snapshotId: string;
  /** ISO 8601 */
  timestamp: string;
  type: 'full' | 'incremental';
  /** null for full, reference for incremental */
  parentSnapshotId: string | null;
  /**
   * Legacy (v1) transport: fixed-size chunks of the whole blob.
   * Empty on v2 snapshots, which use `files` instead.
   */
  chunks: ChunkRef[];
  /**
   * v2 content-addressed file set. Each snapshot lists its COMPLETE set of
   * files (self-describing — no parent chain needed to restore). Incremental
   * backups simply skip uploading objects already present on the backend.
   */
  files?: FileRef[];
  /** Total size in bytes (encrypted) */
  totalSize: number;
  /**
   * SHA-256 (hex) of the plaintext export blob this snapshot represents.
   * Used to verify end-to-end integrity after restore.
   * Absent on legacy (pre-integrity) snapshots — restore skips the check then.
   */
  blobHash?: string;
  /** Size in bytes of the plaintext export blob. */
  blobSize?: number;
  metadata: SnapshotMetadata;
}

export interface SnapshotMetadata {
  elementCount: number;
  linkCount: number;
  assetCount: number;
}

export interface ChunkRef {
  /** SHA-256 of the encrypted content */
  chunkId: string;
  /** Relative path on the backend */
  path: string;
  /** Size in bytes (encrypted) */
  size: number;
  /** Reassembly order */
  order: number;
}

/** v2 content-addressed reference to a single ZIP entry. */
export interface FileRef {
  /** Path of the entry inside the export ZIP. */
  pathInZip: string;
  /** SHA-256 (hex) of the PLAINTEXT entry — the content address. */
  entryHash: string;
  /** Object path on the backend (`<dossierHash>/objects/<entryHash>.enc`). */
  path: string;
  /** Size in bytes of the encrypted object. */
  encSize: number;
  /** Order of the entry in the original ZIP (reassembly order). */
  order: number;
}

/**
 * Backend object paths referenced by a snapshot, regardless of format.
 * v2 snapshots reference content-addressed objects; v1 reference chunks.
 */
export function snapshotRefPaths(snap: SnapshotEntry): string[] {
  if (snap.files && snap.files.length > 0) return snap.files.map(f => f.path);
  return snap.chunks.map(c => c.path);
}
