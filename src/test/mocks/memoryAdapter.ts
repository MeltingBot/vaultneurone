// ─── In-Memory Storage Adapter (test mock) ───────────────────
//
// A StorageAdapter backed by a Map, with fault-injection helpers
// for testing failure paths (upload errors, corruption).

import type { StorageAdapter } from '../../storage/storageAdapter.ts';
import { VaultStorageError } from '../../storage/storageAdapter.ts';

export interface MemoryAdapter extends StorageAdapter {
  /** Raw backing store (path → encrypted bytes). */
  readonly store: Map<string, ArrayBuffer>;
  /** Total successful put() calls so far. */
  putCount(): number;
  /** Make every put() beyond the Nth (1-based) throw a network error. */
  failPutAfter(n: number): void;
  /** Corrupt the stored bytes at `path` (flip a byte inside the ciphertext). */
  corrupt(path: string): void;
  /** Reset fault injection. */
  reset(): void;
}

export function createMemoryAdapter(): MemoryAdapter {
  const store = new Map<string, ArrayBuffer>();
  let puts = 0;
  let failAfter = Infinity;

  function copy(buf: ArrayBuffer): ArrayBuffer {
    return buf.slice(0);
  }

  return {
    store,
    putCount: () => puts,
    failPutAfter(n: number) { failAfter = n; },
    reset() { failAfter = Infinity; puts = 0; },

    corrupt(path: string) {
      const buf = store.get(path);
      if (!buf) throw new Error(`corrupt(): no object at ${path}`);
      const bytes = new Uint8Array(buf);
      // Flip a byte well inside the ciphertext (past the 16-byte VN header)
      const idx = Math.min(20, bytes.length - 1);
      bytes[idx] ^= 0xff;
    },

    async testConnection() { return { ok: true }; },

    async put(path: string, data: ArrayBuffer) {
      puts++;
      if (puts > failAfter) {
        throw new VaultStorageError(`injected put failure (#${puts})`, 'network');
      }
      store.set(path, copy(data));
    },

    async get(path: string) {
      const buf = store.get(path);
      if (!buf) throw new VaultStorageError(`not found: ${path}`, 'not_found');
      return copy(buf);
    },

    async delete(path: string) {
      store.delete(path);
    },

    async exists(path: string) {
      return store.has(path);
    },

    async list(prefix: string) {
      return Array.from(store.keys()).filter(k => k.startsWith(prefix));
    },

    async getSize(path: string) {
      const buf = store.get(path);
      if (!buf) throw new VaultStorageError(`not found: ${path}`, 'not_found');
      return buf.byteLength;
    },
  };
}
