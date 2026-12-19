// ─── A dossier's last change ─────────────────────────────────
//
// ZN v3 leaves `dossier.updatedAt` as it is when only the DataLake changes,
// and notes that instant in `dossier.lakeChangedAt` (local to the device,
// emitted as `dossier:dataLakeChanged`). A backup must cover the later one.

type Instant = string | Date | number | null | undefined;

/** The latest of the given instants; values that are not dates are left out. Null if none is. */
export function latestChange(...values: Instant[]): Date | null {
  let latest: number | null = null;
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const ms = new Date(value).getTime();
    if (!Number.isNaN(ms) && (latest === null || ms > latest)) latest = ms;
  }
  return latest === null ? null : new Date(latest);
}

/** What a backup of this dossier must cover: its own change or its DataLake's, the later one. */
export function dossierLastChange(dossier: {
  updatedAt?: Instant;
  createdAt?: Instant;
  lakeChangedAt?: Instant;
}): Date | null {
  return latestChange(dossier.updatedAt || dossier.createdAt, dossier.lakeChangedAt);
}
