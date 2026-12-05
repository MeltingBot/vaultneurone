// ─── File System Access API Adapter ──────────────────────────
//
// Uses showDirectoryPicker() for local storage (USB, external drive,
// synced folder). The directory handle is persisted in IndexedDB
// so the user doesn't have to re-pick each session — only a
// permission prompt is shown on restart.
//
// Not available in Firefox.

import type { StorageAdapter } from './storageAdapter.ts';
import { VaultStorageError } from './storageAdapter.ts';
import type { FSConfig } from '../types/config.ts';

const IDB_NAME = 'vaultneurone-fs';
const IDB_STORE = 'handles';
const IDB_KEY = 'root';

export class FSAdapter implements StorageAdapter {
  private directoryName: string;
  private rootHandle: FileSystemDirectoryHandle | null = null;

  constructor(config: FSConfig) {
    this.directoryName = config.directoryName;
  }

  /**
   * Check if the File System Access API is available.
   */
  static isSupported(): boolean {
    return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
  }

  /**
   * Prompt user to select a directory. Must be called from a user gesture.
   * Persists the handle in IndexedDB for future sessions.
   */
  async requestAccess(): Promise<FileSystemDirectoryHandle> {
    if (!FSAdapter.isSupported()) {
      throw new VaultStorageError(
        'File System Access API not supported in this browser',
        'unknown',
      );
    }

    const handle = await (window as any).showDirectoryPicker({
      mode: 'readwrite',
      startIn: 'documents',
    });

    this.rootHandle = handle;
    this.directoryName = handle.name;

    // Persist in IndexedDB so we can recover it on next session
    await saveHandleToIDB(handle);

    return handle;
  }

  /**
   * Try to restore a previously persisted handle from IndexedDB.
   * Returns true if the handle was recovered and permission granted.
   */
  async tryRestoreHandle(): Promise<boolean> {
    try {
      const handle = await loadHandleFromIDB();
      if (!handle) return false;

      // Re-request permission (browser shows a small prompt, no picker)
      const perm = await (handle as any).requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') return false;

      this.rootHandle = handle;
      this.directoryName = handle.name;
      return true;
    } catch {
      return false;
    }
  }

  getDirectoryName(): string {
    return this.rootHandle?.name ?? this.directoryName;
  }

  hasHandle(): boolean {
    return this.rootHandle !== null;
  }

  private ensureHandle(): FileSystemDirectoryHandle {
    if (!this.rootHandle) {
      throw new VaultStorageError(
        'No directory selected — click to select a folder',
        'auth',
      );
    }
    return this.rootHandle;
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      const root = this.ensureHandle();

      // Verify we have readwrite permission
      const perm = await (root as any).requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        return { ok: false, error: 'Permission denied' };
      }

      // Write + delete test file
      const testFile = await root.getFileHandle('.vaultneurone-test', { create: true });
      const writable = await testFile.createWritable();
      await writable.write('vault-connection-test');
      await writable.close();
      await root.removeEntry('.vaultneurone-test');

      return { ok: true };
    } catch (err) {
      return { ok: false, error: this.formatError(err).message };
    }
  }

  async put(path: string, data: ArrayBuffer): Promise<void> {
    const root = this.ensureHandle();
    const dirHandle = await this.ensureParentDirs(root, path);
    const fileName = path.split('/').pop()!;

    const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(data);
    } finally {
      await writable.close();
    }
  }

  async get(path: string): Promise<ArrayBuffer> {
    const root = this.ensureHandle();
    try {
      const fileHandle = await this.resolveFileHandle(root, path);
      const file = await fileHandle.getFile();
      return file.arrayBuffer();
    } catch (err) {
      if (err instanceof VaultStorageError) throw err;
      throw new VaultStorageError(`File not found: ${path}`, 'not_found', err);
    }
  }

  async delete(path: string): Promise<void> {
    const root = this.ensureHandle();
    const parts = path.split('/').filter(Boolean);
    const fileName = parts.pop()!;

    try {
      let dir = root;
      for (const segment of parts) {
        dir = await dir.getDirectoryHandle(segment);
      }
      await dir.removeEntry(fileName);
    } catch {
      // Already gone — OK
    }
  }

  async exists(path: string): Promise<boolean> {
    const root = this.ensureHandle();
    try {
      await this.resolveFileHandle(root, path);
      return true;
    } catch {
      return false;
    }
  }

  async list(prefix: string): Promise<string[]> {
    const root = this.ensureHandle();
    const results: string[] = [];

    try {
      let dir = root;
      const prefixParts = prefix.split('/').filter(Boolean);
      for (const segment of prefixParts) {
        dir = await dir.getDirectoryHandle(segment);
      }

      await this.listRecursive(dir, prefix, results);
    } catch {
      // Directory doesn't exist — return empty
    }

    return results;
  }

  async getSize(path: string): Promise<number> {
    const root = this.ensureHandle();
    const fileHandle = await this.resolveFileHandle(root, path);
    const file = await fileHandle.getFile();
    return file.size;
  }

  // ─── Helpers ──────────────────────────────────────────────

  private async resolveFileHandle(
    root: FileSystemDirectoryHandle,
    path: string,
  ): Promise<FileSystemFileHandle> {
    const parts = path.split('/').filter(Boolean);
    const fileName = parts.pop()!;

    let dir = root;
    for (const segment of parts) {
      dir = await dir.getDirectoryHandle(segment);
    }

    return dir.getFileHandle(fileName);
  }

  private async ensureParentDirs(
    root: FileSystemDirectoryHandle,
    path: string,
  ): Promise<FileSystemDirectoryHandle> {
    const parts = path.split('/').filter(Boolean);
    parts.pop(); // Remove filename

    let dir = root;
    for (const segment of parts) {
      dir = await dir.getDirectoryHandle(segment, { create: true });
    }
    return dir;
  }

  private async listRecursive(
    dir: FileSystemDirectoryHandle,
    prefix: string,
    results: string[],
  ): Promise<void> {
    const normalizedPrefix = prefix.endsWith('/') ? prefix : prefix + '/';

    for await (const [name, handle] of (dir as any).entries()) {
      const fullPath = normalizedPrefix + name;
      if (handle.kind === 'file') {
        results.push(fullPath);
      } else if (handle.kind === 'directory') {
        await this.listRecursive(handle, fullPath, results);
      }
    }
  }

  private formatError(err: unknown): VaultStorageError {
    if (err instanceof VaultStorageError) return err;
    const msg = err instanceof Error ? err.message : 'Unknown FS error';

    if (msg.includes('not allowed') || msg.includes('permission')) {
      return new VaultStorageError(msg, 'auth', err);
    }
    if (msg.includes('not found') || msg.includes('NotFoundError')) {
      return new VaultStorageError(msg, 'not_found', err);
    }
    if (msg.includes('quota') || msg.includes('QuotaExceeded')) {
      return new VaultStorageError(msg, 'quota', err);
    }

    return new VaultStorageError(msg, 'unknown', err);
  }
}

// ─── IndexedDB persistence for FileSystemDirectoryHandle ────

function openIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveHandleToIDB(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(handle, IDB_KEY);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

async function loadHandleFromIDB(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
    req.onsuccess = () => { db.close(); resolve(req.result ?? null); };
    req.onerror = () => { db.close(); reject(req.error); };
  });
}
