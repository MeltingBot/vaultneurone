import { describe, it, expect } from 'vitest';
import { encryptChunk, decryptChunk, isVNEncrypted, createStandaloneCryptoProvider } from '../vaultCrypto.ts';
import { deriveVEK, generateSalt, generateVekCheck, verifyVekCheck } from '../keyDerivation.ts';
import { VN_MAGIC, VN_VERSION, VN_HEADER_SIZE } from '../../constants.ts';

// ─── Helper ──────────────────────────────────────────────────

async function makeTestKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

// ─── Encrypt / Decrypt ───────────────────────────────────────

describe('vaultCrypto', () => {
  it('roundtrip encrypt/decrypt', async () => {
    const key = await makeTestKey();
    const plaintext = new TextEncoder().encode('Hello VaultNeurone!');

    const encrypted = await encryptChunk(plaintext.buffer, key);
    const decrypted = await decryptChunk(encrypted, key);

    expect(new Uint8Array(decrypted)).toEqual(plaintext);
  });

  it('produces VN envelope format', async () => {
    const key = await makeTestKey();
    const plaintext = new Uint8Array([1, 2, 3, 4]);

    const encrypted = await encryptChunk(plaintext.buffer, key);
    const bytes = new Uint8Array(encrypted);

    // Magic bytes
    expect(bytes[0]).toBe(VN_MAGIC[0]); // 0x56
    expect(bytes[1]).toBe(VN_MAGIC[1]); // 0x4E
    // Version
    expect(bytes[2]).toBe(VN_VERSION);  // 0x01
    // Reserved
    expect(bytes[3]).toBe(0x00);
    // Total size: header(16) + plaintext(4) + GCM tag(16)
    expect(bytes.length).toBe(VN_HEADER_SIZE + 4 + 16);
  });

  it('different IVs for same plaintext', async () => {
    const key = await makeTestKey();
    const plaintext = new Uint8Array([42]);

    const enc1 = new Uint8Array(await encryptChunk(plaintext.buffer, key));
    const enc2 = new Uint8Array(await encryptChunk(plaintext.buffer, key));

    // IVs at offset 4..15 should differ
    const iv1 = enc1.slice(4, 16);
    const iv2 = enc2.slice(4, 16);
    expect(iv1).not.toEqual(iv2);
  });

  it('rejects corrupted ciphertext (GCM integrity)', async () => {
    const key = await makeTestKey();
    const plaintext = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

    const encrypted = await encryptChunk(plaintext.buffer, key);
    const corrupted = new Uint8Array(encrypted);
    // Flip a byte in the ciphertext area
    corrupted[VN_HEADER_SIZE + 2] ^= 0xff;

    await expect(decryptChunk(corrupted.buffer, key)).rejects.toThrow();
  });

  it('rejects buffer too small', async () => {
    const key = await makeTestKey();
    const tiny = new Uint8Array(10);

    await expect(decryptChunk(tiny.buffer, key)).rejects.toThrow('too small');
  });

  it('rejects invalid magic bytes', async () => {
    const key = await makeTestKey();
    const buf = new Uint8Array(40);
    buf[0] = 0x00;
    buf[1] = 0x00;

    await expect(decryptChunk(buf.buffer, key)).rejects.toThrow('magic bytes');
  });

  it('rejects unsupported version', async () => {
    const key = await makeTestKey();
    const buf = new Uint8Array(40);
    buf[0] = VN_MAGIC[0];
    buf[1] = VN_MAGIC[1];
    buf[2] = 0xFF; // bad version

    await expect(decryptChunk(buf.buffer, key)).rejects.toThrow('unsupported version');
  });

  it('isVNEncrypted detects VN magic', async () => {
    const key = await makeTestKey();
    const encrypted = await encryptChunk(new Uint8Array(10).buffer, key);

    expect(isVNEncrypted(encrypted)).toBe(true);
    expect(isVNEncrypted(new ArrayBuffer(10))).toBe(false);
  });

  it('handles empty plaintext', async () => {
    const key = await makeTestKey();
    const encrypted = await encryptChunk(new ArrayBuffer(0), key);
    const decrypted = await decryptChunk(encrypted, key);

    expect(decrypted.byteLength).toBe(0);
  });

  it('handles large plaintext (1MB)', async () => {
    const key = await makeTestKey();
    const plaintext = new Uint8Array(1024 * 1024);
    // Fill in 64KB chunks (getRandomValues limit)
    for (let offset = 0; offset < plaintext.length; offset += 65536) {
      const chunk = plaintext.subarray(offset, Math.min(offset + 65536, plaintext.length));
      crypto.getRandomValues(chunk);
    }

    const encrypted = await encryptChunk(plaintext.buffer, key);
    const decrypted = await decryptChunk(encrypted, key);

    expect(new Uint8Array(decrypted)).toEqual(plaintext);
  });
});

// ─── CryptoProvider ──────────────────────────────────────────

describe('createStandaloneCryptoProvider', () => {
  it('roundtrip via CryptoProvider interface', async () => {
    const key = await makeTestKey();
    const provider = createStandaloneCryptoProvider(key);
    const data = new TextEncoder().encode('test data');

    const encrypted = await provider.encrypt(data.buffer);
    const decrypted = await provider.decrypt(encrypted);

    expect(new Uint8Array(decrypted)).toEqual(data);
  });
});

// ─── Key Derivation ──────────────────────────────────────────

describe('keyDerivation', () => {
  it('deriveVEK is deterministic (same password + salt)', async () => {
    const salt = generateSalt();
    const key1 = await deriveVEK('mypassword', salt);
    const key2 = await deriveVEK('mypassword', salt);

    // Can't compare CryptoKeys directly, so encrypt same data and compare
    const data = new TextEncoder().encode('test');
    const iv = new Uint8Array(12); // fixed IV for comparison
    const enc1 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key1, data);
    const enc2 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key2, data);

    expect(new Uint8Array(enc1)).toEqual(new Uint8Array(enc2));
  });

  it('different passwords produce different keys', async () => {
    const salt = generateSalt();
    const key1 = await deriveVEK('password1', salt);
    const key2 = await deriveVEK('password2', salt);

    const data = new TextEncoder().encode('test');
    const iv = new Uint8Array(12);
    const enc1 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key1, data);
    const enc2 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key2, data);

    expect(new Uint8Array(enc1)).not.toEqual(new Uint8Array(enc2));
  });

  it('different salts produce different keys', async () => {
    const salt1 = generateSalt();
    const salt2 = generateSalt();
    const key1 = await deriveVEK('samepassword', salt1);
    const key2 = await deriveVEK('samepassword', salt2);

    const data = new TextEncoder().encode('test');
    const iv = new Uint8Array(12);
    const enc1 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key1, data);
    const enc2 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key2, data);

    expect(new Uint8Array(enc1)).not.toEqual(new Uint8Array(enc2));
  });

  it('generateSalt produces 16 bytes', () => {
    const salt = generateSalt();
    expect(salt.length).toBe(16);
  });

  it('generateSalt produces random values', () => {
    const salt1 = generateSalt();
    const salt2 = generateSalt();
    expect(salt1).not.toEqual(salt2);
  });

  it('VEK check roundtrip', async () => {
    const salt = generateSalt();
    const vek = await deriveVEK('testpassword', salt);

    const check = await generateVekCheck(vek);
    expect(typeof check).toBe('string');
    expect(check.length).toBeGreaterThan(0);

    expect(await verifyVekCheck(vek, check)).toBe(true);
  });

  it('VEK check rejects wrong password', async () => {
    const salt = generateSalt();
    const vek1 = await deriveVEK('correctpassword', salt);
    const vek2 = await deriveVEK('wrongpassword', salt);

    const check = await generateVekCheck(vek1);
    expect(await verifyVekCheck(vek2, check)).toBe(false);
  });
});
