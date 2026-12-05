import { describe, it, expect, beforeEach } from 'vitest';

import { performBackup } from '../backupService.ts';
import { performRestore, listRemoteDossiers, loadDossierManifest } from '../restoreService.ts';
import { deleteSnapshot } from '../snapshotService.ts';
import { hashDossierId } from '../indexService.ts';
import { MANIFEST_FILENAME, OBJECTS_DIR } from '../../constants.ts';
import { buildZip, parseZipEntries } from '../../snapshot/zipUtils.ts';
import { createMemoryAdapter, type MemoryAdapter } from '../../test/mocks/memoryAdapter.ts';
import { createTestCrypto } from '../../test/mocks/crypto.ts';
import { installMockHost, type MockHostControls } from '../../test/mocks/hostApi.ts';
import type { CryptoProvider } from '../../types/events.ts';

// ─── Helpers ─────────────────────────────────────────────────

const VAULT_ID = 'vault-test';

function patternBytes(size: number, seed = 0): Uint8Array {
  const a = new Uint8Array(size);
  for (let i = 0; i < size; i++) a[i] = (i + seed) % 256;
  return a;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function makeZip(entries: Array<{ name: string; data: Uint8Array }>): Promise<Uint8Array> {
  const blob = await buildZip(entries);
  return new Uint8Array(await blob.arrayBuffer());
}

/** Parse a restored blob's entries into a name→bytes map for comparison. */
async function entryMap(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const m = new Map<string, Uint8Array>();
  const buf = bytes.slice().buffer as ArrayBuffer;
  for (const e of await parseZipEntries(buf)) {
    m.set(e.name, e.data);
  }
  return m;
}

function objectCount(adapter: MemoryAdapter, dossierHash: string): Promise<number> {
  return adapter.list(`${dossierHash}/${OBJECTS_DIR}`).then(l => l.length);
}

// ─── CAS backup / restore ────────────────────────────────────

describe('backup → restore (content-addressed)', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;
  let ctrl: MockHostControls;

  beforeEach(async () => {
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
    ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1' }] });
  });

  it('round-trips a zip dossier entry-for-entry', async () => {
    const a = patternBytes(1000, 1);
    const b = patternBytes(2000, 2);
    ctrl.setExport('d1', await makeZip([{ name: 'elements.json', data: a }, { name: 'assets/x.bin', data: b }]));

    const res = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    expect(res.success).toBe(true);
    expect(res.objectsUploaded).toBe(2);
    expect(res.type).toBe('full');

    const entries = await listRemoteDossiers(adapter, crypto);
    const restore = await performRestore(entries[0], null, adapter, crypto);
    expect(restore.success).toBe(true);

    const restored = await entryMap(ctrl.lastImport!.bytes);
    expect(sameBytes(restored.get('elements.json')!, a)).toBe(true);
    expect(sameBytes(restored.get('assets/x.bin')!, b)).toBe(true);
  });

  it('handles a non-zip export via the whole-blob fallback', async () => {
    const payload = patternBytes(5000);
    ctrl.setExport('d1', payload);

    const res = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    expect(res.success).toBe(true);
    expect(res.objectsUploaded).toBe(1);

    const entries = await listRemoteDossiers(adapter, crypto);
    const restore = await performRestore(entries[0], null, adapter, crypto);
    expect(restore.success).toBe(true);
    expect(sameBytes(ctrl.lastImport!.bytes, payload)).toBe(true); // byte-identical
  });

  it('restores a specific (older) snapshot', async () => {
    const a = patternBytes(800, 1);
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: a }, { name: 'b', data: patternBytes(900, 2) }]));
    const b1 = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    ctrl.setExport('d1', await makeZip([{ name: 'a', data: a }, { name: 'b', data: patternBytes(900, 99) }]));
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    const entries = await listRemoteDossiers(adapter, crypto);
    const restore = await performRestore(entries[0], b1.snapshotId, adapter, crypto);
    expect(restore.success).toBe(true);

    const restored = await entryMap(ctrl.lastImport!.bytes);
    expect(sameBytes(restored.get('b')!, patternBytes(900, 2))).toBe(true); // OLD content
  });

  it('self-heals the index: drops entries whose manifest is gone', async () => {
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: patternBytes(100) }]));
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    const dossierHash = await hashDossierId('d1');
    await adapter.delete(`${dossierHash}/${MANIFEST_FILENAME}`);

    expect(await listRemoteDossiers(adapter, crypto)).toHaveLength(0);
  });

  it('checks manifests in parallel, keeps entries on network error, drops missing ones', async () => {
    const ids = ['d1', 'd2', 'd3', 'd4'];
    ctrl = installMockHost({ dossiers: ids.map(id => ({ id, name: `Dossier ${id}` })) });
    for (const id of ids) {
      ctrl.setExport(id, await makeZip([{ name: 'a', data: patternBytes(100, id.charCodeAt(1)) }]));
      await performBackup(id, `Dossier ${id}`, adapter, crypto, VAULT_ID);
    }
    const missing = `${await hashDossierId('d2')}/${MANIFEST_FILENAME}`;
    const failing = `${await hashDossierId('d3')}/${MANIFEST_FILENAME}`;
    await adapter.delete(missing);

    const realExists = adapter.exists.bind(adapter);
    let inFlight = 0;
    let maxInFlight = 0;
    adapter.exists = async (path: string) => {
      if (!path.endsWith(MANIFEST_FILENAME)) return realExists(path);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 5));
      inFlight--;
      if (path === failing) throw new Error('network');
      return realExists(path);
    };

    const names = (await listRemoteDossiers(adapter, crypto)).map(e => e.dossierName);
    expect(names).toEqual(['Dossier d1', 'Dossier d3', 'Dossier d4']);
    expect(maxInFlight).toBeGreaterThan(1);
  });

  it('deleteSnapshot removes the snapshot and its exclusive objects', async () => {
    const dossierHash = await hashDossierId('d1');

    // Two backups sharing NO content → all objects are exclusive
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: patternBytes(300, 1) }]));
    const b1 = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: patternBytes(300, 50) }]));
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    expect(await objectCount(adapter, dossierHash)).toBe(2);

    await deleteSnapshot('d1', b1.snapshotId, adapter, crypto);

    const manifest = await loadDossierManifest(adapter, crypto, dossierHash);
    expect(manifest!.snapshots).toHaveLength(1);
    expect(manifest!.snapshots[0].snapshotId).not.toBe(b1.snapshotId);
    expect(await objectCount(adapter, dossierHash)).toBe(1); // b1's exclusive object gone
  });

  it('a backup after deleting a snapshot does not resurrect it', async () => {
    const dossierHash = await hashDossierId('d1');

    ctrl.setExport('d1', await makeZip([{ name: 'a', data: patternBytes(400, 1) }]));
    const a = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: patternBytes(400, 2) }]));
    const b = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    await deleteSnapshot('d1', a.snapshotId, adapter, crypto);

    // A fresh backup AFTER the delete must build on the post-delete manifest.
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: patternBytes(400, 3) }]));
    const c = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    const manifest = await loadDossierManifest(adapter, crypto, dossierHash);
    const ids = manifest!.snapshots.map(s => s.snapshotId);
    expect(ids).not.toContain(a.snapshotId); // stays deleted
    expect(ids).toEqual([b.snapshotId, c.snapshotId]);
  });
});

// ─── Incremental dedup ───────────────────────────────────────

describe('incremental dedup (CAS)', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;
  let ctrl: MockHostControls;

  beforeEach(async () => {
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
    ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1' }] });
  });

  it('uploads only the changed object on the second backup', async () => {
    const a = patternBytes(1000, 1);
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: a }, { name: 'b', data: patternBytes(1000, 2) }]));
    const b1 = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    expect(b1.objectsUploaded).toBe(2);
    expect(b1.type).toBe('full');

    // Change only 'b'; 'a' is unchanged → must be reused
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: a }, { name: 'b', data: patternBytes(1000, 7) }]));
    const b2 = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    expect(b2.objectsUploaded).toBe(1);
    expect(b2.objectsReused).toBe(1);
    expect(b2.type).toBe('incremental');

    const dossierHash = await hashDossierId('d1');
    expect(await objectCount(adapter, dossierHash)).toBe(3); // a, b@2, b@7
  });

  it('uploads nothing when the dossier is unchanged', async () => {
    const zip = await makeZip([{ name: 'a', data: patternBytes(500, 1) }, { name: 'b', data: patternBytes(500, 2) }]);
    ctrl.setExport('d1', zip);
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    ctrl.setExport('d1', zip);
    const b2 = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    expect(b2.objectsUploaded).toBe(0);
    expect(b2.objectsReused).toBe(2);
  });
});

// ─── Failure handling ────────────────────────────────────────

describe('backup failure handling', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;
  let ctrl: MockHostControls;

  beforeEach(async () => {
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
    ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1' }] });
  });

  it('fails cleanly on a mid-upload error and writes no manifest', async () => {
    ctrl.setExport('d1', await makeZip([
      { name: 'a', data: patternBytes(100, 1) },
      { name: 'b', data: patternBytes(100, 2) },
      { name: 'c', data: patternBytes(100, 3) },
    ]));
    adapter.failPutAfter(1); // first object ok, the rest throw

    const res = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    expect(res.success).toBe(false);
    expect(res.error).toBeTruthy();

    const dossierHash = await hashDossierId('d1');
    expect(await adapter.exists(`${dossierHash}/${MANIFEST_FILENAME}`)).toBe(false);

    const state = ctrl.pluginData.get('vaultneurone|d1|backup-state') as { status?: string } | undefined;
    expect(state?.status).toBe('error');
  });

  it('resumes after a failed backup: objects already on the backend are not re-uploaded', async () => {
    ctrl.setExport('d1', await makeZip([
      { name: 'a', data: patternBytes(100, 1) },
      { name: 'b', data: patternBytes(100, 2) },
      { name: 'c', data: patternBytes(100, 3) },
    ]));
    adapter.failPutAfter(1); // one orphan object left, no manifest
    expect((await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID)).success).toBe(false);
    adapter.reset();

    // Object presence must come from one listing, not a HEAD per object.
    let existsCalls = 0;
    const exists = adapter.exists.bind(adapter);
    adapter.exists = async (p: string) => {
      if (p.includes(`/${OBJECTS_DIR}/`)) existsCalls++;
      return exists(p);
    };

    const res = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    expect(res.success).toBe(true);
    expect(res.objectsUploaded).toBe(2);
    expect(res.objectsReused).toBe(1);
    expect(existsCalls).toBe(0);
    expect(res.totalSize).toBeGreaterThan(0);

    const entries = await listRemoteDossiers(adapter, crypto);
    const restore = await performRestore(entries[0], null, adapter, crypto);
    expect(restore.success).toBe(true);
    const restored = await entryMap(ctrl.lastImport!.bytes);
    expect(sameBytes(restored.get('a')!, patternBytes(100, 1))).toBe(true);
    expect(sameBytes(restored.get('c')!, patternBytes(100, 3))).toBe(true);
  });

  it('falls back to per-object checks when listing the objects directory fails', async () => {
    ctrl.setExport('d1', await makeZip([
      { name: 'a', data: patternBytes(100, 1) },
      { name: 'b', data: patternBytes(100, 2) },
    ]));
    adapter.failPutAfter(1); // one orphan object left, no manifest
    expect((await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID)).success).toBe(false);
    adapter.reset();
    adapter.list = async () => { throw new Error('PROPFIND 404'); };

    const res = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    expect(res.success).toBe(true);
    expect(res.objectsUploaded).toBe(1);
    expect(res.objectsReused).toBe(1); // found through exists(), not re-uploaded
  });

  it('reports a cancel during upload as such and writes no manifest', async () => {
    ctrl.setExport('d1', await makeZip(
      Array.from({ length: 20 }, (_, i) => ({ name: `f${i}`, data: patternBytes(100, i) })),
    ));
    const controller = new AbortController();
    const put = adapter.put.bind(adapter);
    adapter.put = async (path: string, data: ArrayBuffer) => {
      if (adapter.putCount() === 3) controller.abort();
      return put(path, data);
    };

    const res = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID, undefined, controller.signal);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Backup cancelled');
    expect(adapter.putCount()).toBeLessThan(20);

    const dossierHash = await hashDossierId('d1');
    expect(await adapter.exists(`${dossierHash}/${MANIFEST_FILENAME}`)).toBe(false);
  });
});

// ─── Integrity verification (étape B) ────────────────────────

describe('restore integrity verification', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;
  let ctrl: MockHostControls;

  beforeEach(async () => {
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
    ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1' }] });
  });

  async function writeManifest(dossierHash: string, manifest: unknown): Promise<void> {
    const json = JSON.stringify(manifest);
    const plaintext = new TextEncoder().encode(json).buffer as ArrayBuffer;
    const encrypted = await crypto.encrypt(plaintext);
    await adapter.put(`${dossierHash}/${MANIFEST_FILENAME}`, encrypted);
  }

  it('records blobHash and blobSize in the snapshot', async () => {
    const zip = await makeZip([{ name: 'a', data: patternBytes(640) }]);
    ctrl.setExport('d1', zip);
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    const dossierHash = await hashDossierId('d1');
    const manifest = await loadDossierManifest(adapter, crypto, dossierHash);
    const snap = manifest!.snapshots[0];
    expect(snap.blobSize).toBe(zip.length);
    expect(snap.blobHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects restore when the whole-blob checksum is tampered', async () => {
    // Non-zip export → whole-blob (exact) path, where blobHash IS verified.
    ctrl.setExport('d1', patternBytes(1500));
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    const dossierHash = await hashDossierId('d1');
    const manifest = await loadDossierManifest(adapter, crypto, dossierHash);
    manifest!.snapshots[0].blobHash = 'f'.repeat(64);
    await writeManifest(dossierHash, manifest);

    const entries = await listRemoteDossiers(adapter, crypto);
    const restore = await performRestore(entries[0], null, adapter, crypto);
    expect(restore.success).toBe(false);
    expect(restore.errors.join(' ')).toMatch(/integrity/i);
    expect(ctrl.lastImport).toBeNull();
  });

  it('rejects restore when an object is corrupted on the backend', async () => {
    ctrl.setExport('d1', await makeZip([{ name: 'a', data: patternBytes(1500) }]));
    const b = await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    const dossierHash = await hashDossierId('d1');
    const manifest = await loadDossierManifest(adapter, crypto, dossierHash);
    const objPath = manifest!.snapshots.find(s => s.snapshotId === b.snapshotId)!.files![0].path;
    adapter.corrupt(objPath);

    const entries = await listRemoteDossiers(adapter, crypto);
    const restore = await performRestore(entries[0], null, adapter, crypto);
    expect(restore.success).toBe(false);
    expect(ctrl.lastImport).toBeNull();
  });
});
