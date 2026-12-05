// ─── Adapter Factory ─────────────────────────────────────────
//
// Creates a StorageAdapter from a VaultConfig.

import type { VaultConfig, S3Config, WebDAVConfig, FSConfig } from '../types/config.ts';
import type { StorageAdapter } from './storageAdapter.ts';
import { S3Adapter } from './s3Adapter.ts';
import { WebDAVAdapter } from './webdavAdapter.ts';
import { FSAdapter } from './fsAdapter.ts';

// Cached FS adapter — the directory handle persists across calls
// but NOT across browser restarts (user must re-select).
let cachedFsAdapter: FSAdapter | null = null;

export function createAdapter(config: VaultConfig): StorageAdapter {
  switch (config.backendType) {
    case 's3':
      return new S3Adapter(config.backendConfig as S3Config);
    case 'webdav':
      return new WebDAVAdapter(config.backendConfig as WebDAVConfig);
    case 'fs':
      return getFsAdapter(config);
    default:
      throw new Error(`Unknown backend type: ${config.backendType}`);
  }
}

/**
 * Like createAdapter, but for the FS backend it also restores the directory
 * handle from IndexedDB when the cached adapter has none (fresh page load or
 * browser restart). Must be called from a user gesture so the browser's
 * permission prompt is allowed; call it at the start of backup/restore actions.
 *
 * Non-FS backends behave exactly like createAdapter.
 */
export async function prepareAdapter(config: VaultConfig): Promise<StorageAdapter> {
  const adapter = createAdapter(config);
  if (config.backendType === 'fs') {
    const fs = adapter as FSAdapter;
    if (!fs.hasHandle()) {
      await fs.tryRestoreHandle();
    }
  }
  return adapter;
}

/**
 * Get or create the cached FS adapter (for setting the handle from UI).
 */
export function getFsAdapter(config: VaultConfig): FSAdapter {
  if (!cachedFsAdapter) {
    cachedFsAdapter = new FSAdapter(config.backendConfig as FSConfig);
  }
  return cachedFsAdapter;
}

/**
 * Clear the cached FS adapter (e.g. when config changes).
 */
export function clearFsAdapter(): void {
  cachedFsAdapter = null;
}

/**
 * Whether the storage backend is ready to use. Always true for S3/WebDAV.
 * For FS, true only when a directory handle is currently held (after
 * selection or a successful restore).
 */
export function isBackendReady(config: VaultConfig): boolean {
  if (config.backendType !== 'fs') return true;
  return getFsAdapter(config).hasHandle();
}

/**
 * Re-prompt the user to select the local directory (FS backend). Must be
 * called from a user gesture. Returns true if a folder was selected.
 */
export async function reconnectFsFolder(config: VaultConfig): Promise<boolean> {
  const fs = getFsAdapter(config);
  try {
    await fs.requestAccess();
    return true;
  } catch {
    return false; // user cancelled the picker
  }
}
