---
title: "Backup"
weight: 1
---

# Backup

VaultNeurone backs up your investigation dossiers as encrypted snapshots to the backend of your choice.

## Manual backup

### Back up the current dossier

1. Open a dossier in ZeroNeurone
2. Click the **Vault badge** in the header (or use `Ctrl+Shift+S`)
3. In the modal, click **Backup**
4. Progress is displayed in real-time (export, encryption, upload)
5. A confirmation message appears when complete

You can also trigger a backup from the **context menu** on the canvas (right-click > **Backup**).

### Back up all dossiers

1. On the home page (dossier list view), click **Backup all**
2. The modal displays the list of dossiers with their status:
   - Dossiers modified since the last backup
   - Dossiers never backed up
   - Dossiers already up to date (skipped)
3. Backup runs sequentially, one dossier at a time
4. A summary is displayed at the end (successes, errors, skipped)

### Clean up orphans

In the **Backup all** modal, the **Clean up orphans** action removes from the
backend any objects no longer referenced by a restore point. Orphans can appear
after an interrupted backup (objects uploaded but the manifest never written).
The operation is safe: it only touches data that is already unreferenced.
VaultNeurone also runs a targeted cleanup at startup for dossiers whose last
backup had failed.

## Incremental backup

VaultNeurone only re-uploads what changed. Each file in the export archive is
identified by the SHA-256 hash of its content and stored once on the backend
(content-addressed storage). In practice:

- A dossier **unchanged** since the last backup uploads **nothing**.
- If a single element or asset changes, **only** the matching object is uploaded.
- Identical objects are shared across restore points (deduplication).

Each restore point is **self-contained**: it lists its complete set of files and
does not depend on previous backups to be restored.

## Technical process

Each backup follows these steps:

1. **Export**: the dossier is exported via the ZeroNeurone API (elements, links, assets, metadata) as a ZIP archive
2. **Analysis**: the archive is split per entry; each entry receives a SHA-256 fingerprint of its content
3. **Selection**: only entries absent from the backend are kept for upload
4. **Encryption**: each kept object is encrypted individually (AES-256-GCM)
5. **Upload**: objects are uploaded in parallel (3 concurrent maximum), with exponential backoff retry
6. **Manifest**: an encrypted manifest describes the snapshot (complete file set, blob fingerprint and size, timestamp, statistics)
7. **Index**: the remote index is updated to reference the new snapshot

{{< hint info >}}
Manifest and index writes are protected against concurrent access (two tabs, two
machines, or a backup in progress during a deletion): each write merges onto the
latest known version.
{{< /hint >}}

## Backup modal

Clicking the Vault badge in the header opens the backup modal for the current dossier:

- **Status**: last backup, unsaved changes, or not configured
- **Backup button**: triggers a manual backup
- **Restore button**: switches to the restore modal
- **Restore points**: list of available snapshots with their date and size
- **Deletion**: ability to delete individual snapshots

In standalone mode, the vault password is requested before backup if the vault is not yet unlocked.

{{< hint info >}}
During a backup, you can continue working normally --- the backup runs in the background.
{{< /hint >}}

## Common errors

| Error | Cause | Solution |
|---|---|---|
| Invalid credentials | Incorrect S3 key or WebDAV password | Check the configuration |
| CORS error | S3 bucket without CORS configuration | Add CORS headers to the bucket |
| Insufficient storage | Storage quota exceeded | Free up space or increase the quota |
| Session locked | DEK mode, ZN session locked | Unlock the ZeroNeurone session |
| Timeout | Slow server or unstable network | Retry, check the connection |

Each operation is automatically retried up to 3 times with exponential backoff before reporting the error.
