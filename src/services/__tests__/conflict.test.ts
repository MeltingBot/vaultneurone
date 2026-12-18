import { describe, it, expect } from 'vitest';

import { detectConflict } from '../restoreService.ts';
import { installMockHost } from '../../test/mocks/hostApi.ts';
import type { RemoteIndexEntry } from '../../types/manifest.ts';

function entry(lastBackupAt: string): RemoteIndexEntry {
  return {
    dossierHash: 'hash-d1',
    realDossierId: 'd1',
    dossierName: 'Dossier 1',
    lastBackupAt,
    snapshotCount: 1,
  };
}

describe('detectConflict', () => {
  it('returns null when the dossier is not local', async () => {
    installMockHost({ dossiers: [] });
    expect(await detectConflict(entry('2026-12-10T10:00:00.000Z'))).toBeNull();
  });

  it('recommends overwrite when the backup is newer than a Date updatedAt', async () => {
    installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1', updatedAt: new Date('2026-12-01T10:00:00.000Z') }] });
    const c = await detectConflict(entry('2026-12-10T10:00:00.000Z'));
    expect(c?.recommendation).toBe('overwrite');
    expect(c?.localUpdatedAt).toBe('2026-12-01T10:00:00.000Z');
  });

  it('recommends a copy when the local dossier changed after the backup', async () => {
    installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1', updatedAt: new Date('2026-12-15T10:00:00.000Z') }] });
    const c = await detectConflict(entry('2026-12-10T10:00:00.000Z'));
    expect(c?.recommendation).toBe('copy');
  });

  it('accepts an ISO string updatedAt', async () => {
    installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1', updatedAt: '2026-12-15T10:00:00.000Z' }] });
    const c = await detectConflict(entry('2026-12-10T10:00:00.000Z'));
    expect(c?.recommendation).toBe('copy');
  });

  it('recommends overwrite when the local dossier has no date', async () => {
    installMockHost({ dossiers: [{ id: 'd1', name: 'Dossier 1' }] });
    const c = await detectConflict(entry('2026-12-10T10:00:00.000Z'));
    expect(c?.recommendation).toBe('overwrite');
    expect(c?.localUpdatedAt).toBe('');
  });
});
