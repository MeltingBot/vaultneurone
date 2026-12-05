# Spec: `api.encryption.getRecoveryMeta()` -- ZN Plugin API Evolution

## Context

VaultNeurone provides a standalone Go recovery tool (`tools/vault-recovery/`) that can
decrypt backups from an S3/WebDAV/FS backend using only a password, without needing
VaultNeurone or ZeroNeurone installed.

In **standalone mode**, this works today: the PBKDF2 salt is stored in plaintext in
`vault-meta.json` on the remote backend, and the tool derives the VEK from the password.

In **DEK mode**, the chunks are encrypted with ZN's DEK (via `api.encryption.encrypt()`).
To recover these backups offline, the tool needs the ZN encryption metadata:
- `salt` (PBKDF2 salt, 16 bytes)
- `encryptedDEK` (DEK encrypted with KEK, AES-256-GCM)
- `dekIV` (12-byte IV used for DEK encryption)
- `version` (schema version: 1 = 100k iterations, 2 = 600k iterations)

This metadata is currently stored in ZN's `_encryptionMeta` Dexie table but is not
exposed to plugins.

## Requested API

Add to `pluginAPI.ts` encryption section:

```typescript
/**
 * Returns encryption metadata needed for offline backup recovery.
 * All fields are already encrypted or non-secret:
 *   - salt: not secret (needed for PBKDF2 derivation)
 *   - encryptedDEK: encrypted with KEK (requires master password to decrypt)
 *   - dekIV: not secret (nonce for AES-GCM)
 *   - version: determines PBKDF2 iteration count
 *
 * Returns null if encryption is not enabled or metadata is unavailable.
 */
getRecoveryMeta(): Promise<{
  salt: string;          // base64-encoded, 16 bytes
  encryptedDEK: string;  // base64-encoded
  dekIV: string;         // base64-encoded, 12 bytes
  version: number;       // 1 or 2
} | null>;
```

## Implementation in ZN

```typescript
// In pluginAPI.ts, encryption section:

async getRecoveryMeta() {
  if (!useEncryptionStore.getState().isEnabled) return null;
  try {
    const meta = await db._encryptionMeta.get('main');
    if (!meta) return null;

    const toBase64 = (buf: ArrayBuffer) => {
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return btoa(binary);
    };

    return {
      salt: toBase64(meta.salt),
      encryptedDEK: toBase64(meta.encryptedDEK),
      dekIV: toBase64(meta.dekIV),
      version: meta.version,
    };
  } catch {
    return null;
  }
},
```

Requires importing `db` from `'../db/database'` (already imported in pluginAPI.ts).

## Security Analysis

**No security reduction.** The metadata exposed is:

| Field | Secret? | Rationale |
|-------|---------|-----------|
| `salt` | No | Standard PBKDF2 salt, stored alongside password-derived material |
| `encryptedDEK` | Encrypted | Cannot be decrypted without the ZN master password (PBKDF2 + AES-GCM) |
| `dekIV` | No | AES-GCM nonce, public by design |
| `version` | No | Determines iteration count, not a secret |

An attacker with `vault-meta.json` (which includes this data) still needs to brute-force
the master password through 600k PBKDF2 iterations to recover the KEK, then decrypt the
DEK. This is equivalent to attacking the `_encryptionMeta` table in IndexedDB directly.

## Usage in VaultNeurone

When saving `vault-meta.json` in DEK mode, VaultNeurone will call `getRecoveryMeta()`
and include the result:

```typescript
// VaultConfigModal.tsx, on save (DEK mode):
const recoveryMeta = await api.encryption.getRecoveryMeta?.();
await saveVaultMeta(adapter, {
  version: '1.0.0',
  vaultId: config.vaultId,
  encryptionMode: 'dek',
  dekRecovery: recoveryMeta ?? undefined,
});
```

The Go recovery tool then reads `vault-meta.json`, derives the KEK from the ZN master
password, decrypts the DEK, and uses it to decrypt OPFS-format chunks (magic `0xE3E3`).

## Fallback

If `api.encryption.getRecoveryMeta` is not yet available in ZN, the recovery tool
only supports standalone mode. The tool detects this and shows a clear error message.

## Chunk Format Difference (DEK vs Standalone)

| Mode | Chunk format | Magic bytes | Header size |
|------|-------------|-------------|-------------|
| Standalone | VN envelope | `0x56 0x4E` ("VN") | 16 bytes (magic+ver+reserved+IV) |
| DEK | OPFS format | `0xE3 0xE3` | 14 bytes (magic+IV) |

The recovery tool auto-detects the format from magic bytes.
