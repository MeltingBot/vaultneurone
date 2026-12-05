// ─── Key Derivation (Standalone Mode) ────────────────────────
//
// PBKDF2-SHA256 with 600k iterations.
// Web Crypto API only — no external library.

import {
  PBKDF2_ITERATIONS,
  SALT_LENGTH,
  KEY_LENGTH,
  VEK_CHECK_CONSTANT,
} from '../constants.ts';

/**
 * Generate a cryptographically secure random salt.
 */
export function generateSalt(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
}

/**
 * Derive a Vault Encryption Key (VEK) from a password and salt
 * using PBKDF2-SHA256 with 600k iterations.
 */
export async function deriveVEK(
  password: string,
  salt: Uint8Array,
): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: KEY_LENGTH },
    false, // non-extractable
    ['encrypt', 'decrypt'],
  );
}

/**
 * Generate a check value for VEK verification.
 * HMAC-SHA256 of a known constant with the VEK.
 * Returns base64-encoded string.
 */
export async function generateVekCheck(vek: CryptoKey): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(VEK_CHECK_CONSTANT);

  // Use the VEK to encrypt the constant — we can't do HMAC with AES key,
  // so we encrypt with a fixed IV (all zeros). This is safe because:
  // - The plaintext is always the same known constant
  // - We only store the result, never reuse this IV for actual data
  const iv = new Uint8Array(12); // all zeros — only used for check
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    vek,
    data,
  );

  return bufferToBase64(new Uint8Array(encrypted));
}

/**
 * Verify a password against a stored VEK check value.
 * Uses constant-time comparison to prevent timing attacks.
 */
export async function verifyVekCheck(
  vek: CryptoKey,
  storedCheck: string,
): Promise<boolean> {
  const computed = await generateVekCheck(vek);
  if (computed.length !== storedCheck.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ storedCheck.charCodeAt(i);
  }
  return diff === 0;
}

// ─── Helpers ──────────────────────────────────────────────────

export function bufferToBase64(buffer: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < buffer.length; i++) {
    binary += String.fromCharCode(buffer[i]);
  }
  return btoa(binary);
}

export function base64ToBuffer(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
