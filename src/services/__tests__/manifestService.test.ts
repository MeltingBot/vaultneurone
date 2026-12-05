import { describe, it, expect, beforeEach } from 'vitest';

import { loadManifest, saveManifest, updateManifest } from '../manifestService.ts';
import { createMemoryAdapter, type MemoryAdapter } from '../../test/mocks/memoryAdapter.ts';
import { createTestCrypto } from '../../test/mocks/crypto.ts';
import type { CryptoProvider } from '../../types/events.ts';
import type { RemoteManifest, SnapshotEntry } from '../../types/manifest.ts';

const HASH = 'deadbeef';

function snap(id: string): SnapshotEntry {
  return {
    snapshotId: id,
    timestamp: `2026-01-01T00:00:0${id}Z`,
    type: 'full',
    parentSnapshotId: null,
    chunks: [],
    files: [{ pathInZip: id, entryHash: id, path: `${HASH}/objects/${id}.enc`, encSize: 1, order: 0 }],
    totalSize: 1,
    metadata: { elementCount: 0, linkCount: 0, assetCount: 0 },
  };
}

function manifest(ids: string[]): RemoteManifest {
  return { version: '2.0.0', vaultId: 'v', dossierHash: HASH, createdAt: '2026-01-01T00:00:00Z', snapshots: ids.map(snap) };
}

describe('updateManifest (optimistic concurrency)', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;

  beforeEach(async () => {
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
  });

  it('bumps the revision on each write', async () => {
    const r1 = await updateManifest(adapter, crypto, HASH, () => manifest(['1']));
    expect(r1!.revision).toBe(1);
    const r2 = await updateManifest(adapter, crypto, HASH, (cur) => ({ ...cur!, snapshots: [...cur!.snapshots, snap('2')] }));
    expect(r2!.revision).toBe(2);
    expect(r2!.snapshots.map(s => s.snapshotId)).toEqual(['1', '2']);
  });

  it('treats a null mutation result as a no-op (no write)', async () => {
    const before = adapter.putCount();
    const res = await updateManifest(adapter, crypto, HASH, () => null);
    expect(res).toBeNull();
    expect(adapter.putCount()).toBe(before); // nothing written
  });

  it('a delete is NOT resurrected by a later append (merge-on-latest)', async () => {
    // Seed [A, B]
    await saveManifest(adapter, crypto, HASH, manifest(['A', 'B']));

    // Delete A
    await updateManifest(adapter, crypto, HASH, (cur) => ({
      ...cur!,
      snapshots: cur!.snapshots.filter(s => s.snapshotId !== 'A'),
    }));

    // A later backup appends C — it reloads the latest (A already gone)
    await updateManifest(adapter, crypto, HASH, (cur) => ({
      ...cur!,
      snapshots: [...cur!.snapshots, snap('C')],
    }));

    const final = await loadManifest(adapter, crypto, HASH);
    expect(final!.snapshots.map(s => s.snapshotId)).toEqual(['B', 'C']); // A stays deleted
  });

  it('propagates a throw from mutate without writing', async () => {
    await saveManifest(adapter, crypto, HASH, manifest(['A']));
    const before = adapter.putCount();
    await expect(
      updateManifest(adapter, crypto, HASH, () => { throw new Error('limit'); }),
    ).rejects.toThrow('limit');
    expect(adapter.putCount()).toBe(before);
  });
});
