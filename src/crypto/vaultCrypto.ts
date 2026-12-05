// ─── Vault Crypto (Standalone Mode) ──────────────────────────
//
// AES-256-GCM encryption/decryption with VN chunk envelope format.
// Web Crypto API only — no external library.
//
// Chunk format:
//   [0x56 0x4E]  magic "VN" (2 bytes)
//   [0x01]       version (1 byte)
//   [0x00]       reserved (1 byte)
//   [12 bytes]   IV (nonce)
//   [variable]   AES-256-GCM ciphertext + auth tag (16 bytes appended by WebCrypto)

import {
  VN_MAGIC,
  VN_VERSION,
  IV_LENGTH,
  TAG_LENGTH,
  VN_HEADER_SIZE,
} from '../constants.ts';

import type { CryptoProvider } from '../types/events.ts';

/**
 * Encrypt a plaintext buffer using AES-256-GCM with the VN envelope format.
 */
export async function encryptChunk(
  plaintext: ArrayBuffer,
  key: CryptoKey,
): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: TAG_LENGTH },
    key,
    plaintext,
  );

  // Build envelope: magic(2) + version(1) + reserved(1) + iv(12) + ciphertext
  const envelope = new Uint8Array(VN_HEADER_SIZE + ciphertext.byteLength);
  envelope[0] = VN_MAGIC[0]; // 0x56
  envelope[1] = VN_MAGIC[1]; // 0x4E
  envelope[2] = VN_VERSION;  // 0x01
  envelope[3] = 0x00;        // reserved
  envelope.set(iv, 4);
  envelope.set(new Uint8Array(ciphertext), VN_HEADER_SIZE);

  return envelope.buffer;
}

/**
 * Decrypt a VN-formatted encrypted buffer.
 */
export async function decryptChunk(
  encrypted: ArrayBuffer,
  key: CryptoKey,
): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(encrypted);

  if (bytes.length < VN_HEADER_SIZE + TAG_LENGTH / 8) {
    throw new Error('VaultCrypto: buffer too small to be a valid VN chunk');
  }

  // Validate magic bytes
  if (bytes[0] !== VN_MAGIC[0] || bytes[1] !== VN_MAGIC[1]) {
    throw new Error('VaultCrypto: invalid magic bytes — not a VN chunk');
  }

  // Validate version
  if (bytes[2] !== VN_VERSION) {
    throw new Error(`VaultCrypto: unsupported version ${bytes[2]}`);
  }

  // Extract IV and ciphertext
  const iv = bytes.slice(4, 4 + IV_LENGTH);
  const ciphertext = bytes.slice(VN_HEADER_SIZE);

  return crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, tagLength: TAG_LENGTH },
    key,
    ciphertext,
  );
}

/**
 * Check if a buffer has the VN magic bytes.
 */
export function isVNEncrypted(buf: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buf);
  return bytes.length >= 2 && bytes[0] === VN_MAGIC[0] && bytes[1] === VN_MAGIC[1];
}

/**
 * Create a CryptoProvider from a standalone VEK.
 */
export function createStandaloneCryptoProvider(vek: CryptoKey): CryptoProvider {
  return {
    encrypt: (plaintext) => encryptChunk(plaintext, vek),
    decrypt: (ciphertext) => decryptChunk(ciphertext, vek),
  };
}
