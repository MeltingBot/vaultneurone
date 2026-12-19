// ─── Restore in progress ─────────────────────────────────────
//
// A restore empties the dossier, or creates a new one, then loads the
// archive; ZN emits dossier:updated and dossier:dataLakeChanged along the
// way. The auto-backup must not export a dossier while it is half loaded:
// it waits until no restore runs in this tab.

let running = 0;

/** Whether a restore runs in this tab. */
export function isRestoreInProgress(): boolean {
  return running > 0;
}

/** Runs `restore`, seen as a restore in progress until it settles. */
export async function whileRestoring<T>(restore: () => Promise<T>): Promise<T> {
  running++;
  try {
    return await restore();
  } finally {
    running--;
  }
}
