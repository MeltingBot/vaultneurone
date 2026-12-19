import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { performBackup } from '../backupService.ts';
import { performRestore, listRemoteDossiers } from '../restoreService.ts';
import { PLUGIN_ID } from '../../constants.ts';
import { createMemoryAdapter, type MemoryAdapter } from '../../test/mocks/memoryAdapter.ts';
import { createTestCrypto } from '../../test/mocks/crypto.ts';
import { installMockHost, type MockHostControls } from '../../test/mocks/hostApi.ts';
import type { CryptoProvider } from '../../types/events.ts';

// After a restore, the rename (updatedAt) and the DataLake load (ZN v3
// lakeChangedAt) date the dossier after its snapshot. The same dossier back
// from its latest snapshot is marked backed up now; any other restore is not.

const VAULT_ID = 'vault-test';
const FIRST = '2026-12-18T09:00:00.000Z';
const SECOND = '2026-12-18T10:00:00.000Z';
const RESTORED = '2026-12-18T12:00:00.000Z';

describe('backup state after a restore', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;
  let ctrl: MockHostControls;
  let first: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
    ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1' }] });
    vi.setSystemTime(new Date(FIRST));
    ctrl.setExport('d1', new Uint8Array([1, 2, 3]));
    first = (await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID)).snapshotId!;
    vi.setSystemTime(new Date(SECOND));
    ctrl.setExport('d1', new Uint8Array([4, 5, 6]));
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);
    vi.setSystemTime(new Date(RESTORED));
  });
  afterEach(() => { vi.useRealTimers(); });

  const lastBackupAt = (dossierId: string) =>
    (ctrl.pluginData.get(`${PLUGIN_ID}|${dossierId}|backup-state`) as { lastBackupAt: string }).lastBackupAt;

  it('marks the same dossier, restored from its latest snapshot, backed up now', async () => {
    const [entry] = await listRemoteDossiers(adapter, crypto);
    const result = await performRestore(entry, null, adapter, crypto, { targetDossierId: 'd1' });
    expect(result.success).toBe(true);
    expect(lastBackupAt('d1')).toBe(RESTORED);
  });

  it('keeps the snapshot date for an older snapshot', async () => {
    const [entry] = await listRemoteDossiers(adapter, crypto);
    await performRestore(entry, first, adapter, crypto, { targetDossierId: 'd1' });
    expect(lastBackupAt('d1')).toBe(FIRST);
  });

  it('keeps the snapshot date for a copy under a new id', async () => {
    const [entry] = await listRemoteDossiers(adapter, crypto);
    const result = await performRestore(entry, null, adapter, crypto, { suffix: ' (copie)' });
    expect(result.dossierId).not.toBe('d1');
    expect(lastBackupAt(result.dossierId!)).toBe(SECOND);
  });

  it('keeps the snapshot date when it overwrites another local dossier', async () => {
    const [entry] = await listRemoteDossiers(adapter, crypto);
    await performRestore(entry, null, adapter, crypto, { targetDossierId: 'other' });
    expect(lastBackupAt('other')).toBe(SECOND);
  });
});
