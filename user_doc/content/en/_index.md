---
title: "VaultNeurone Documentation"
type: docs
---

# VaultNeurone

**Your investigations, encrypted, backed up, under your control.**

VaultNeurone is an encrypted backup plugin for [ZeroNeurone](https://zeroneurone.com). It backs up your investigation dossiers to a storage of your choice, without ever exposing your data in cleartext.

## Philosophy

- **Zero trust on the server** --- data is encrypted (AES-256-GCM) before leaving the browser. The storage server only sees opaque blobs.
- **BYOS (Bring Your Own Storage)** --- you choose the backend: S3 compatible, WebDAV or local folder. No vendor-hosted infrastructure.
- **Explicit by default** --- the first backup is always manual. Automatic backup is opt-in.

## Features

| Feature | Description |
|---|---|
| [Backup]({{< relref "features/backup" >}}) | Full dossier backup |
| [Restore]({{< relref "features/restore" >}}) | Restore a dossier from a restore point |
| [Automatic backup]({{< relref "features/auto-backup" >}}) | Periodic background backup |
| [Retention]({{< relref "features/retention" >}}) | Automatic cleanup of old snapshots |

## Supported backends

| Backend | Type | Advantage |
|---|---|---|
| **S3 compatible** | Cloud | OVH, Scaleway, AWS, MinIO, Backblaze B2 |
| **WebDAV** | Cloud / Self-hosted | Nextcloud, ownCloud, Synology |
| **Local folder** | Local | USB drive, external disk, synced folder |

## Quick start

1. [Install VaultNeurone]({{< relref "getting-started/installation" >}})
2. [Configure storage and encryption]({{< relref "getting-started/configuration" >}})
3. Open a dossier, click the Vault badge in the header and click **Backup**
