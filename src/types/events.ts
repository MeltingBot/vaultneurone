// ─── Internal Event & Status Types ───────────────────────────

export type VaultStatus =
  | 'idle'
  | 'backing-up'
  | 'restoring'
  | 'error'
  | 'not-configured';

export interface BackupState {
  status: VaultStatus;
  /** ISO 8601 or null */
  lastBackupAt: string | null;
  lastError: string | null;
  /** 0-100 */
  progress: number;
  currentOperation: string | null;
}

export const INITIAL_BACKUP_STATE: BackupState = {
  status: 'not-configured',
  lastBackupAt: null,
  lastError: null,
  progress: 0,
  currentOperation: null,
};

// ─── Crypto Provider ─────────────────────────────────────────

/** Abstraction over DEK mode and standalone mode encryption. */
export interface CryptoProvider {
  encrypt(plaintext: ArrayBuffer): Promise<ArrayBuffer>;
  decrypt(ciphertext: ArrayBuffer): Promise<ArrayBuffer>;
}

// ─── Storage Errors ──────────────────────────────────────────

export type VaultStorageErrorCode =
  | 'auth'
  | 'not_found'
  | 'quota'
  | 'network'
  | 'timeout'
  | 'cors'
  | 'unknown';

// ─── Backup/Restore Results ──────────────────────────────────

export interface BackupResult {
  success: boolean;
  snapshotId: string;
  /** Back-compat: equals objectsUploaded for v2 backups. */
  chunksUploaded: number;
  totalSize: number;
  /** v2: number of content-addressed objects actually uploaded. */
  objectsUploaded?: number;
  /** v2: number of objects skipped because already present (dedup). */
  objectsReused?: number;
  /** v2: 'full' (first/periodic) or 'incremental'. */
  type?: 'full' | 'incremental';
  /** Duration in milliseconds */
  duration: number;
  error?: string;
}

export interface RestoreResult {
  success: boolean;
  dossierId: string;
  elementsImported: number;
  linksImported: number;
  assetsImported: number;
  errors: string[];
  warnings: string[];
}

export interface ConflictInfo {
  localDossierId: string;
  localName: string;
  localUpdatedAt: string;
  remoteBackupAt: string;
  recommendation: 'overwrite' | 'copy';
}
