// ─── useVaultUnlocked Hook ───────────────────────────────────
//
// Reactive standalone vault lock state. Re-renders when the VEK
// is unlocked or cleared, via the cryptoFactory lock notifier.

import { useState, useEffect } from 'react';
import { isVaultUnlocked, onVaultLockChange } from '../crypto/cryptoFactory.ts';

export function useVaultUnlocked(): boolean {
  const [unlocked, setUnlocked] = useState(isVaultUnlocked());

  useEffect(() => {
    // Sync in case the state changed between initial render and subscription.
    setUnlocked(isVaultUnlocked());
    return onVaultLockChange(setUnlocked);
  }, []);

  return unlocked;
}
