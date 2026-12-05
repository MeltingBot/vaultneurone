// ─── Storage Adapter Interface ───────────────────────────────
//
// Abstract interface for all storage backends.
// Each adapter must implement this contract.

import type { VaultStorageErrorCode } from '../types/events.ts';

export interface StorageAdapter {
  /** Test connectivity and write permissions. */
  testConnection(): Promise<{ ok: boolean; error?: string }>;

  /** Upload data to a path. */
  put(path: string, data: ArrayBuffer, signal?: AbortSignal): Promise<void>;

  /** Download data from a path. */
  get(path: string, signal?: AbortSignal): Promise<ArrayBuffer>;

  /** Delete an object at path. */
  delete(path: string, signal?: AbortSignal): Promise<void>;

  /** Check if an object exists. */
  exists(path: string, signal?: AbortSignal): Promise<boolean>;

  /** List objects under a prefix. Returns relative paths. */
  list(prefix: string, signal?: AbortSignal): Promise<string[]>;

  /** Get the size of an object in bytes. */
  getSize(path: string, signal?: AbortSignal): Promise<number>;
}

/**
 * Typed error for storage operations.
 */
export class VaultStorageError extends Error {
  readonly code: VaultStorageErrorCode;
  override readonly cause: unknown;

  constructor(message: string, code: VaultStorageErrorCode, cause?: unknown) {
    super(message);
    this.name = 'VaultStorageError';
    this.code = code;
    this.cause = cause;
  }
}
