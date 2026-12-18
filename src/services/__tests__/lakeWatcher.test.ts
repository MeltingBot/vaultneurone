import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import {
  startLakeWatcher,
  hasLakeWatch,
  getLakeChangedAt,
  latestChange,
  onLakeChanged,
  LAKE_WRITE_DELAY_MS,
} from '../lakeWatcher.ts';
import { isBackupUpToDate } from '../scheduler.ts';
import { installMockHost } from '../../test/mocks/hostApi.ts';

describe('latestChange', () => {
  it('keeps the later of the dossier change and the DataLake change', () => {
    const updated = new Date('2026-12-01T10:00:00.000Z');
    expect(latestChange(updated, '2026-12-05T10:00:00.000Z')?.toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(latestChange(updated, '2026-11-01T10:00:00.000Z')?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });

  it('leaves out missing and unreadable values', () => {
    expect(latestChange(null, null)).toBeNull();
    expect(latestChange(undefined, 'not a date')).toBeNull();
    expect(latestChange('2026-12-01T10:00:00.000Z', null)?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });

  it('makes a dossier dirty when only its DataLake changed after the backup', () => {
    const backup = '2026-12-03T10:00:00.000Z';
    const updated = new Date('2026-12-01T10:00:00.000Z');
    expect(isBackupUpToDate(backup, latestChange(updated, null))).toBe(true);
    expect(isBackupUpToDate(backup, latestChange(updated, '2026-12-04T10:00:00.000Z'))).toBe(false);
  });
});

describe('startLakeWatcher', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does nothing on a ZN without api.datalake', async () => {
    const ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'D1' }] });
    expect(hasLakeWatch()).toBe(false);
    const stop = startLakeWatcher();
    await vi.advanceTimersByTimeAsync(0);
    expect(ctrl.lakeWatched()).toEqual([]);
    stop();
  });

  it('stores the instant of a DataLake change and tells the listeners', async () => {
    const ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'D1' }, { id: 'd2', name: 'D2' }], withDatalake: true });
    expect(hasLakeWatch()).toBe(true);
    const seen: string[] = [];
    const unsubscribe = onLakeChanged((id) => seen.push(id));
    const stop = startLakeWatcher();
    await vi.advanceTimersByTimeAsync(0); // dossier list read
    expect(ctrl.lakeWatched().sort()).toEqual(['d1', 'd2']);

    vi.setSystemTime(new Date('2026-12-18T09:00:00.000Z'));
    ctrl.changeLake('d1');
    expect(await getLakeChangedAt('d1')).toBeNull(); // not written yet
    await vi.advanceTimersByTimeAsync(LAKE_WRITE_DELAY_MS);

    expect(await getLakeChangedAt('d1')).toBe('2026-12-18T09:00:00.000Z');
    expect(await getLakeChangedAt('d2')).toBeNull();
    expect(seen).toEqual(['d1']);
    unsubscribe();
    stop();
  });

  it('stores a burst of changes once, with the last instant', async () => {
    const ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'D1' }], withDatalake: true });
    const seen: string[] = [];
    const unsubscribe = onLakeChanged((id) => seen.push(id));
    const stop = startLakeWatcher();
    await vi.advanceTimersByTimeAsync(0);

    vi.setSystemTime(new Date('2026-12-18T09:00:00.000Z'));
    ctrl.changeLake('d1');
    vi.setSystemTime(new Date('2026-12-18T09:00:00.500Z'));
    ctrl.changeLake('d1');
    await vi.advanceTimersByTimeAsync(LAKE_WRITE_DELAY_MS);

    expect(seen).toEqual(['d1']);
    expect(await getLakeChangedAt('d1')).toBe('2026-12-18T09:00:00.500Z');
    unsubscribe();
    stop();
  });

  it('watches a dossier created later and forgets a deleted one', async () => {
    const ctrl = installMockHost({ dossiers: [], withDatalake: true });
    const stop = startLakeWatcher();
    await vi.advanceTimersByTimeAsync(0);
    expect(ctrl.lakeWatched()).toEqual([]);

    ctrl.emitEvent('dossier:created', 'd3');
    expect(ctrl.lakeWatched()).toEqual(['d3']);
    ctrl.emitEvent('dossier:deleted', 'd3');
    expect(ctrl.lakeWatched()).toEqual([]);
    stop();
  });

  it('stops watching, and stores a change still pending', async () => {
    const ctrl = installMockHost({ dossiers: [{ id: 'd1', name: 'D1' }], withDatalake: true });
    const stop = startLakeWatcher();
    await vi.advanceTimersByTimeAsync(0);

    ctrl.changeLake('d1');
    stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(ctrl.lakeWatched()).toEqual([]);
    expect(await getLakeChangedAt('d1')).not.toBeNull();
  });
});
