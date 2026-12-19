import { describe, it, expect } from 'vitest';

import { latestChange, dossierLastChange } from '../lastChange.ts';
import { isBackupUpToDate } from '../scheduler.ts';

describe('latestChange', () => {
  it('keeps the latest instant, whatever its form', () => {
    const updated = new Date('2026-12-01T10:00:00.000Z');
    expect(latestChange(updated, new Date('2026-12-05T10:00:00.000Z'))?.toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(latestChange(updated, '2026-11-01T10:00:00.000Z')?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(latestChange(updated.getTime())?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });

  it('leaves out missing and unreadable values', () => {
    expect(latestChange(null, undefined, '')).toBeNull();
    expect(latestChange(undefined, 'not a date')).toBeNull();
    expect(latestChange('2026-12-01T10:00:00.000Z', null)?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });
});

describe('dossierLastChange', () => {
  const backup = '2026-12-03T10:00:00.000Z';
  const updatedAt = new Date('2026-12-01T10:00:00.000Z');

  it('makes a dossier dirty when only its DataLake changed after the backup (ZN v3)', () => {
    expect(isBackupUpToDate(backup, dossierLastChange({ updatedAt }))).toBe(true);
    expect(isBackupUpToDate(backup, dossierLastChange({ updatedAt, lakeChangedAt: new Date('2026-12-02T10:00:00.000Z') }))).toBe(true);
    expect(isBackupUpToDate(backup, dossierLastChange({ updatedAt, lakeChangedAt: new Date('2026-12-04T10:00:00.000Z') }))).toBe(false);
  });

  it('falls back on createdAt when updatedAt is missing', () => {
    expect(dossierLastChange({ createdAt: '2026-12-01T10:00:00.000Z' })?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });
});
