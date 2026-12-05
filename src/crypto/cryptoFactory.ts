// ─── Crypto Factory ──────────────────────────────────────────
//
// Creates a CryptoProvider from a VaultConfig.
// Standalone mode: derives VEK from password (requires prompt).
// DEK mode: delegates to ZN encryption API.

import { getHostAPI } from '../hostAPI.ts';
import type { VaultConfig } from '../types/config.ts';
import type { CryptoProvider } from '../types/events.ts';
import { createStandaloneCryptoProvider } from './vaultCrypto.ts';
import { deriveVEK, verifyVekCheck, base64ToBuffer } from './keyDerivation.ts';

// In-memory VEK cache (never persisted)
let cachedVEK: CryptoKey | null = null;

// Listeners notified when the standalone vault lock state changes.
// Used by the scheduler to (re)start after an unlock or stop after a lock.
type VaultLockListener = (unlocked: boolean) => void;
const lockListeners = new Set<VaultLockListener>();

/**
 * Subscribe to standalone vault lock/unlock transitions.
 * Fires `true` on unlock, `false` on lock. Returns an unsubscribe fn.
 */
export function onVaultLockChange(cb: VaultLockListener): () => void {
  lockListeners.add(cb);
  return () => { lockListeners.delete(cb); };
}

function notifyLockChange(unlocked: boolean): void {
  for (const cb of lockListeners) {
    try { cb(unlocked); } catch { /* listener errors are non-fatal */ }
  }
}

/**
 * Create a CryptoProvider from the current vault config.
 *
 * For DEK mode: wraps ZN's api.encryption.encrypt/decrypt.
 * For standalone mode: uses the cached VEK or throws if not unlocked.
 */
export async function createCryptoProvider(config: VaultConfig): Promise<CryptoProvider> {
  if (config.encryptionMode === 'dek') {
    return createDEKCryptoProvider();
  }

  // Standalone mode — requires VEK in memory
  if (!cachedVEK) {
    throw new Error('Vault locked — unlock with your vault password first');
  }

  return createStandaloneCryptoProvider(cachedVEK);
}

/**
 * Unlock the vault by deriving VEK from password (standalone mode).
 * Stores the key in memory only.
 */
export async function unlockVault(password: string, config: VaultConfig): Promise<void> {
  if (password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  if (!config.vekSalt) {
    throw new Error('No VEK salt configured');
  }
  const salt = base64ToBuffer(config.vekSalt);
  const vek = await deriveVEK(password, salt);

  // Verify password against stored check value
  if (config.vekCheck) {
    const valid = await verifyVekCheck(vek, config.vekCheck);
    if (!valid) {
      throw new Error('Bad password');
    }
  }

  cachedVEK = vek;
  notifyLockChange(true);
}

/**
 * Clear the cached VEK if decryption fails (wrong password got through).
 * Call this when a "magic bytes" or DOMException error occurs during decrypt.
 */
export function invalidateVEK(): void {
  const wasUnlocked = cachedVEK !== null;
  cachedVEK = null;
  if (wasUnlocked) notifyLockChange(false);
}

/**
 * Lock the vault by clearing the cached VEK.
 */
export function lockVault(): void {
  const wasUnlocked = cachedVEK !== null;
  cachedVEK = null;
  if (wasUnlocked) notifyLockChange(false);
}

/**
 * Check if the vault has a VEK in memory.
 */
export function isVaultUnlocked(): boolean {
  return cachedVEK !== null;
}

// ─── DEK Provider ───────────────────────────────────────────

function createDEKCryptoProvider(): CryptoProvider {
  const api = getHostAPI();

  if (!api.encryption.isEnabled()) {
    throw new Error('ZN encryption is not enabled');
  }
  if (!api.encryption.isUnlocked()) {
    throw new Error('ZN session is locked — unlock ZeroNeurone first');
  }

  return {
    encrypt: (plaintext) => api.encryption.encrypt(plaintext),
    decrypt: (ciphertext) => api.encryption.decrypt(ciphertext),
  };
}
