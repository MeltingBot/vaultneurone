import { describe, it, expect } from 'vitest';

import { isBackupUpToDate } from '../scheduler.ts';

describe('isBackupUpToDate', () => {
  const change = new Date('2026-11-28T10:00:00.000Z');

  it('is up to date when the backup (ISO string) follows a Date change', () => {
    expect(isBackupUpToDate('2026-11-28T10:05:00.000Z', change)).toBe(true);
  });

  it('is up to date when both instants are equal', () => {
    expect(isBackupUpToDate(change.toISOString(), change)).toBe(true);
  });

  it('is dirty when the change follows the backup', () => {
    expect(isBackupUpToDate('2026-11-28T09:59:59.000Z', change)).toBe(false);
  });

  it('is dirty without a previous backup or with an unreadable date', () => {
    expect(isBackupUpToDate(null, change)).toBe(false);
    expect(isBackupUpToDate(undefined, change)).toBe(false);
    expect(isBackupUpToDate('not a date', change)).toBe(false);
  });

  it('accepts string and timestamp change dates', () => {
    expect(isBackupUpToDate('2026-11-28T10:05:00.000Z', '2026-11-28T10:00:00.000Z')).toBe(true);
    expect(isBackupUpToDate('2026-11-28T10:05:00.000Z', change.getTime())).toBe(true);
  });
});
