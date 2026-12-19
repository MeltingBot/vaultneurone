import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const backups = vi.hoisted(() => [] as string[]);

vi.mock('../backupService.ts', () => ({
  performFullBackup: vi.fn(async (dossierId: string) => { backups.push(dossierId); }),
}));
vi.mock('../maintenanceService.ts', () => ({ repairDossier: vi.fn(async () => {}) }));
vi.mock('../../crypto/cryptoFactory.ts', () => ({ createCryptoProvider: vi.fn(async () => ({})) }));
vi.mock('../../storage/adapterFactory.ts', () => ({ prepareAdapter: vi.fn(async () => ({})) }));

import { createScheduler, RESTORE_RETRY_MS } from '../scheduler.ts';
import { whileRestoring } from '../restoreGuard.ts';
import { PLUGIN_ID } from '../../constants.ts';
import { installMockHost, type MockHostControls } from '../../test/mocks/hostApi.ts';
import type { VaultConfig } from '../../types/config.ts';

const config = {
  vaultId: 'vault-test',
  encryptionMode: 'standalone',
  autoBackup: true,
  autoBackupIntervalMinutes: 60,
} as VaultConfig;

const BACKUP_AT = '2026-12-18T10:00:00.000Z';

function markBackedUp(ctrl: MockHostControls, dossierId: string): void {
  ctrl.pluginData.set(`${PLUGIN_ID}|${dossierId}|backup-state`, { status: 'idle', lastBackupAt: BACKUP_AT });
}

describe('scheduler and the DataLake (ZN v3)', () => {
  beforeEach(() => {
    backups.length = 0;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'));
    vi.stubGlobal('document', { hidden: false, addEventListener: () => {}, removeEventListener: () => {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('backs up a dossier whose DataLake alone changed after the last backup', async () => {
    const updatedAt = new Date('2026-12-18T09:00:00.000Z');
    const ctrl = installMockHost({
      dossiers: [
        { id: 'lake-newer', name: 'A', updatedAt, lakeChangedAt: new Date('2026-12-18T11:00:00.000Z') },
        { id: 'lake-older', name: 'B', updatedAt, lakeChangedAt: new Date('2026-12-18T08:00:00.000Z') },
        { id: 'no-lake', name: 'C', updatedAt },
      ],
    });
    for (const d of ctrl.dossiers) markBackedUp(ctrl, d.id);

    const scheduler = createScheduler(config);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000); // first tick
    scheduler.destroy();

    expect(backups).toEqual(['lake-newer']);
  });

  it('runs soon after dossier:dataLakeChanged, not at the next interval', async () => {
    const ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'D1', updatedAt: new Date('2026-12-18T09:00:00.000Z') }] });
    markBackedUp(ctrl, 'd1');

    const scheduler = createScheduler(config);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(backups).toEqual([]); // up to date

    ctrl.dossiers[0].lakeChangedAt = new Date();
    ctrl.emitEvent('dossier:dataLakeChanged', 'd1');
    await vi.advanceTimersByTimeAsync(30_000);
    scheduler.destroy();

    expect(backups).toEqual(['d1']);
  });

  it('waits while a restore runs, then backs up', async () => {
    const ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'D1', updatedAt: new Date('2026-12-18T11:00:00.000Z') }] });
    // d1 never backed up: dirty, but a restore is loading it
    let finish!: () => void;
    const restoring = whileRestoring(() => new Promise<void>((resolve) => { finish = resolve; }));

    const scheduler = createScheduler(config);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(backups).toEqual([]);
    ctrl.emitEvent('dossier:dataLakeChanged', 'd1');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(backups).toEqual([]);

    finish();
    await restoring;
    await vi.advanceTimersByTimeAsync(RESTORE_RETRY_MS);
    scheduler.destroy();

    expect(backups).toEqual(['d1']);
  });
});
