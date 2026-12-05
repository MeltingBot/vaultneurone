---
title: "Restore"
weight: 2
---

# Restore

VaultNeurone lets you restore an investigation dossier from any available restore point on the backend.

## Restoring a dossier

### From the home page

1. Click **Restore from vault** on the home page
2. The modal displays the list of dossiers backed up on the backend
3. Select a dossier
4. Choose a restore point (the most recent is selected by default)
5. Click **Restore**
6. Progress is displayed (download, decryption, import)

### From the backup modal

1. Open the Vault modal by clicking the badge in the header
2. Click **Restore**
3. Select a restore point
4. Confirm the restoration

### Global restore

1. From the home page, click **Restore from vault**
2. If multiple dossiers are backed up, click **Restore all**
3. Choose the conflict strategy: **Overwrite** or **Import as copy**
4. Restoration runs sequentially, one dossier at a time

## Conflict handling

When a dossier with the same name already exists locally, VaultNeurone detects the conflict and offers two options:

| Option | Behavior |
|---|---|
| **Overwrite local** | The local dossier is replaced with the remote version |
| **Import as copy** | The remote dossier is imported with a " (restored)" suffix |

VaultNeurone compares local and remote modification dates to suggest the most appropriate option:

- If the remote version is more recent: recommends **Overwrite local**
- If the local version is more recent: recommends **Import as copy**

## Technical process

1. **Download**: the restore point's objects are downloaded in parallel (3 concurrent maximum)
2. **Decryption**: each object is decrypted (AES-256-GCM)
3. **Verification**: each object is checked against its content fingerprint
4. **Reconstruction**: the investigation archive is rebuilt from the objects
5. **Import**: the blob is imported via the ZeroNeurone API

## Integrity verification

VaultNeurone verifies data integrity on every restore:

- **Per object**: each decrypted file is compared against the SHA-256
  fingerprint stored in the manifest. Tampering or corruption aborts the restore.
- **Whole blob**: for byte-identical restores (whole-blob, or legacy-format
  backups), the reconstructed blob is compared against the checksum recorded at
  backup time.

On any mismatch, the import is **aborted before writing**: no corrupt data is
imported into ZeroNeurone.

{{< hint info >}}
Restore points created by development versions prior to 1.0 may not be
restorable. Make a fresh backup after upgrading to have a valid restore point.
{{< /hint >}}

## Index integrity

The remote index maintains the list of backed-up dossiers. During restoration, VaultNeurone performs an integrity check:

- Verifies that referenced manifests still exist on the backend
- Removes orphaned entries (missing manifest)
- Deduplicates entries by dossier name

{{< hint info >}}
If the index is corrupted or missing, VaultNeurone attempts to rebuild it from manifests found on the backend.
{{< /hint >}}

## Vault password

In standalone mode, the vault password is requested before restoration. If the password is incorrect, an explicit error message is displayed.

In DEK mode, the ZeroNeurone session must be unlocked to decrypt backups.

{{< hint danger >}}
Make sure to use the **same encryption mode** (DEK or standalone) and the **same password** as when the backup was created. A change in encryption configuration makes old backups inaccessible.
{{< /hint >}}
