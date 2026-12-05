// ─── Test Crypto Provider ────────────────────────────────────
//
// Real AES-256-GCM via the VN envelope, with a freshly generated key.
// Exercises the actual encrypt/decrypt path used in production.

import { createStandaloneCryptoProvider } from '../../crypto/vaultCrypto.ts';
import type { CryptoProvider } from '../../types/events.ts';

export async function createTestCrypto(): Promise<CryptoProvider> {
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return createStandaloneCryptoProvider(key);
}
