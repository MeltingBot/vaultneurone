// ─── DEK Bridge ──────────────────────────────────────────────
//
// Bridges VaultNeurone's auto-backup scheduler with ZN's
// encryption lifecycle (lock/unlock). Pauses operations when
// the session is locked, resumes when unlocked.

import { getHostAPI } from '../hostAPI.ts';

export type DEKState = 'ready' | 'locked' | 'unavailable';

export interface DEKBridge {
  /** Current state of the DEK */
  getState(): DEKState;
  /** Register a callback for when DEK becomes ready */
  onReady(cb: () => void): () => void;
  /** Register a callback for when DEK becomes locked */
  onLock(cb: () => void): () => void;
  /** Clean up all listeners */
  destroy(): void;
}

/**
 * Create a DEK bridge that monitors ZN encryption state.
 * Returns callbacks to react to lock/unlock events.
 */
export function createDEKBridge(): DEKBridge {
  const api = getHostAPI();
  const readyCbs = new Set<() => void>();
  const lockCbs = new Set<() => void>();
  const cleanups: Array<() => void> = [];

  // Listen to ZN encryption lifecycle
  if (api.encryption.isEnabled()) {
    const unsubReady = api.encryption.onReady(() => {
      for (const cb of readyCbs) cb();
    });
    cleanups.push(unsubReady);

    const unsubLock = api.encryption.onLock(() => {
      for (const cb of lockCbs) cb();
    });
    cleanups.push(unsubLock);
  }

  return {
    getState(): DEKState {
      if (!api.encryption.isEnabled()) return 'unavailable';
      return api.encryption.isUnlocked() ? 'ready' : 'locked';
    },

    onReady(cb: () => void): () => void {
      readyCbs.add(cb);
      return () => readyCbs.delete(cb);
    },

    onLock(cb: () => void): () => void {
      lockCbs.add(cb);
      return () => lockCbs.delete(cb);
    },

    destroy(): void {
      for (const cleanup of cleanups) cleanup();
      cleanups.length = 0;
      readyCbs.clear();
      lockCbs.clear();
    },
  };
}
