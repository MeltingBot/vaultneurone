import { describe, it, expect, beforeEach } from 'vitest';

import {
  loadRemoteIndex,
  saveRemoteIndex,
  updateRemoteIndex,
  addOrUpdateEntry,
  removeEntry,
  hashDossierId,
  createEmptyIndex,
} from '../indexService.ts';
import { createMemoryAdapter, type MemoryAdapter } from '../../test/mocks/memoryAdapter.ts';
import { createTestCrypto } from '../../test/mocks/crypto.ts';
import type { CryptoProvider } from '../../types/events.ts';
import type { RemoteIndexEntry } from '../../types/manifest.ts';

function entry(hash: string, name: string, at: string): RemoteIndexEntry {
  return { dossierHash: hash, realDossierId: `id-${hash}`, dossierName: name, lastBackupAt: at, snapshotCount: 1 };
}

describe('indexService pure operations', () => {
  it('addOrUpdateEntry appends a new entry', () => {
    const idx = createEmptyIndex('v');
    const next = addOrUpdateEntry(idx, entry('h1', 'A', '2026-01-01'));
    expect(next.entries).toHaveLength(1);
    expect(idx.entries).toHaveLength(0); // immutable: original untouched
  });

  it('addOrUpdateEntry replaces an existing entry by dossierHash', () => {
    let idx = addOrUpdateEntry(createEmptyIndex('v'), entry('h1', 'A', '2026-01-01'));
    idx = addOrUpdateEntry(idx, entry('h1', 'A renamed', '2026-02-01'));
    expect(idx.entries).toHaveLength(1);
    expect(idx.entries[0].dossierName).toBe('A renamed');
  });

  it('removeEntry drops the matching entry', () => {
    let idx = addOrUpdateEntry(createEmptyIndex('v'), entry('h1', 'A', '2026-01-01'));
    idx = addOrUpdateEntry(idx, entry('h2', 'B', '2026-01-01'));
    idx = removeEntry(idx, 'h1');
    expect(idx.entries.map(e => e.dossierHash)).toEqual(['h2']);
  });

  it('hashDossierId is deterministic and 64 hex chars', async () => {
    const a = await hashDossierId('dossier-x');
    const b = await hashDossierId('dossier-x');
    const c = await hashDossierId('dossier-y');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('indexService encrypted round-trip', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;

  beforeEach(async () => {
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
  });

  it('returns null when no index exists', async () => {
    expect(await loadRemoteIndex(adapter, crypto)).toBeNull();
  });

  it('saves and reloads an encrypted index', async () => {
    const idx = addOrUpdateEntry(createEmptyIndex('vault-1'), entry('h1', 'A', '2026-01-01'));
    await saveRemoteIndex(adapter, idx, crypto);

    const loaded = await loadRemoteIndex(adapter, crypto);
    expect(loaded).not.toBeNull();
    expect(loaded!.vaultId).toBe('vault-1');
    expect(loaded!.entries).toHaveLength(1);
    expect(loaded!.entries[0].dossierHash).toBe('h1');
  });
});

describe('updateRemoteIndex (optimistic concurrency)', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;

  beforeEach(async () => {
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
  });

  it('bumps the revision on each write', async () => {
    const r1 = await updateRemoteIndex(adapter, crypto, 'v', idx => addOrUpdateEntry(idx, entry('h1', 'A', 't')));
    expect(r1.revision).toBe(1);
    const r2 = await updateRemoteIndex(adapter, crypto, 'v', idx => addOrUpdateEntry(idx, entry('h2', 'B', 't')));
    expect(r2.revision).toBe(2);
  });

  it('merges onto the latest index — sequential writers never clobber each other', async () => {
    // The pre-fix bug: a writer persisted its own stale copy, dropping another
    // dossier's entry. Each updateRemoteIndex now re-loads before mutating.
    await updateRemoteIndex(adapter, crypto, 'v', idx => addOrUpdateEntry(idx, entry('h1', 'A', 't')));
    await updateRemoteIndex(adapter, crypto, 'v', idx => addOrUpdateEntry(idx, entry('h2', 'B', 't')));

    const loaded = await loadRemoteIndex(adapter, crypto);
    expect(loaded!.entries.map(e => e.dossierHash).sort()).toEqual(['h1', 'h2']);
    expect(loaded!.revision).toBe(2);
  });
});
