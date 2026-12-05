---
title: "Security"
weight: 3
---

# Security

VaultNeurone is designed with a **zero trust** principle: the storage server never sees your data in cleartext.

## Encryption architecture

All encryption is performed locally in the browser via the Web Crypto API (`crypto.subtle`). No external cryptographic library is used.

### Algorithms

| Operation | Algorithm | Parameters |
|---|---|---|
| Chunk encryption | AES-256-GCM | IV 12 bytes, tag 16 bytes |
| Password derivation (standalone) | PBKDF2-SHA256 | 600,000 iterations, 16-byte salt |
| Chunk fingerprint | SHA-256 | --- |
| Session encryption (DEK) | AES-256-GCM | Via ZeroNeurone API |

### Encrypted chunk format

```
[0x56 0x4E]  magic "VN" (2 bytes)
[0x01]       version (1 byte)
[0x00]       reserved (1 byte)
[12 bytes]   IV (nonce)
[variable]   AES-256-GCM ciphertext
[16 bytes]   GCM authentication tag
```

Each chunk is encrypted independently with its own random IV.

## Two encryption modes

### DEK mode (recommended)

DEK mode uses the ZeroNeurone session key:

- No additional password to manage
- Backup is blocked when the session is locked
- The scheduler pauses automatically and resumes on unlock
- The session key is **never** stored persistently

### Standalone mode

Standalone mode derives a key specific to VaultNeurone:

- The password is derived via PBKDF2-SHA256 (600,000 iterations) into a VEK (Vault Encryption Key)
- The VEK is held in memory only while the vault is "open"
- The VEK is **never** stored on disk, in localStorage, or in IndexedDB

## What is encrypted

| Data | Encrypted? |
|---|---|
| Each data chunk | Yes (AES-256-GCM) |
| Snapshot manifest (`manifest.enc`) | Yes |
| Remote index (`index.enc`) | Yes |
| Credentials stored in pluginData | Yes (via ZN encryption middleware if active) |

## What is NOT encrypted

| Data | Why |
|---|---|
| Chunk filenames on the backend | They are SHA-256 hashes (opaque but not encrypted) |
| Chunk sizes | Visible to the storage backend |
| Local configuration structure | Stored in pluginData (encrypted if ZN encryption is active) |

## Where is the data?

| Data | Storage | Encrypted? |
|---|---|---|
| Vault configuration | pluginData (ZN IndexedDB) | Yes, if ZN encryption active |
| Credentials (S3 keys, WebDAV password) | pluginData (ZN IndexedDB) | Yes, if ZN encryption active |
| Per-dossier backup state | pluginData (ZN IndexedDB) | Yes, if ZN encryption active |
| Backup chunks | Remote backend (S3, WebDAV, FS) | Yes, always (AES-256-GCM) |
| Backed-up dossier index | Remote backend | Yes, always |
| Snapshot manifests | Remote backend | Yes, always |
| Vault password (standalone) | Browser memory only | N/A (never persisted) |
| VEK / DEK key | Browser memory only | N/A (never persisted) |

## Best practices

{{< hint warning >}}
- **Vault password**: in standalone mode, keep your vault password in a safe place. Losing it makes backups permanently inaccessible.
- **HTTPS required**: always use HTTPS for S3 and WebDAV backends. An HTTP connection exposes credentials.
- **No credential sharing**: S3 keys and WebDAV passwords have direct access to encrypted backups.
- **ZN encryption**: enable ZeroNeurone encryption to also protect the local configuration (credentials stored in pluginData).
{{< /hint >}}
