import { describe, it, expect, beforeEach } from 'vitest';

import { performBackup } from '../backupService.ts';
import { repairDossier } from '../maintenanceService.ts';
import { hashDossierId } from '../indexService.ts';
import { OBJECTS_DIR } from '../../constants.ts';
import { createMemoryAdapter, type MemoryAdapter } from '../../test/mocks/memoryAdapter.ts';
import { createTestCrypto } from '../../test/mocks/crypto.ts';
import { installMockHost, type MockHostControls } from '../../test/mocks/hostApi.ts';
import type { CryptoProvider } from '../../types/events.ts';

const VAULT_ID = 'vault-test';

describe('repairDossier (orphan GC)', () => {
  let adapter: MemoryAdapter;
  let crypto: CryptoProvider;
  let ctrl: MockHostControls;

  beforeEach(async () => {
    adapter = createMemoryAdapter();
    crypto = await createTestCrypto();
    ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1' }] });
  });

  it('removes unreferenced objects and keeps referenced ones', async () => {
    ctrl.setExport('d1', new Uint8Array([1, 2, 3, 4, 5])); // non-zip → 1 whole-blob object
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    const dossierHash = await hashDossierId('d1');
    const objDir = `${dossierHash}/${OBJECTS_DIR}`;
    expect(await adapter.list(objDir)).toHaveLength(1);

    // Simulate orphans left by a failed/aborted backup
    await adapter.put(`${objDir}/orphan1.enc`, new Uint8Array([9]).buffer as ArrayBuffer);
    await adapter.put(`${objDir}/orphan2.enc`, new Uint8Array([8]).buffer as ArrayBuffer);
    expect(await adapter.list(objDir)).toHaveLength(3);

    const res = await repairDossier('d1', adapter, crypto);
    expect(res.removed).toBe(2);
    expect(res.kept).toBe(1);
    expect(await adapter.list(objDir)).toHaveLength(1); // referenced object survives
  });

  it('no-op when there are no orphans', async () => {
    ctrl.setExport('d1', new Uint8Array([1, 2, 3]));
    await performBackup('d1', 'Dossier 1', adapter, crypto, VAULT_ID);

    const res = await repairDossier('d1', adapter, crypto);
    expect(res.removed).toBe(0);
    expect(res.kept).toBe(1);
  });
});
