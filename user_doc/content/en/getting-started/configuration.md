---
title: "Configuration"
weight: 2
---

# Configuration

Configuration is done in 3 steps via the setup wizard: backend selection, credentials, and encryption mode.

## Accessing the configuration

1. On the home page, click **Configure** on the Vault card
2. Or from a dossier, click the Vault badge in the header then **Configure**

## Step 1 --- Backend selection

Three backends are available:

### S3 compatible (recommended)

The most versatile mode. Compatible with most object storage providers.

Tested providers:

| Provider | Endpoint | Region |
|---|---|---|
| OVH Object Storage | `https://s3.gra.io.cloud.ovh.net` | `gra` |
| Scaleway | `https://s3.fr-par.scw.cloud` | `fr-par` |
| AWS S3 | `https://s3.eu-west-3.amazonaws.com` | `eu-west-3` |
| MinIO (self-hosted) | `http://localhost:9000` | `us-east-1` |
| Backblaze B2 | `https://s3.us-west-004.backblazeb2.com` | `us-west-004` |

Parameters to fill in:

- **Endpoint**: S3 service URL
- **Region**: region code
- **Bucket**: bucket name (must already exist)
- **Prefix**: sub-folder in the bucket (default `vaultneurone/`)
- **Access Key ID** and **Secret Access Key**: access credentials

{{< hint warning >}}
The bucket must have a CORS configuration allowing requests from your browser. Check your provider's documentation to configure the `Access-Control-Allow-Origin`, `Access-Control-Allow-Methods` and `Access-Control-Allow-Headers` headers.
{{< /hint >}}

### WebDAV

Compatible with standard WebDAV servers.

- **Server URL**: full WebDAV endpoint URL (e.g. `https://cloud.example.com/remote.php/dav/files/user/`)
- **Sub-folder**: destination directory (e.g. `vaultneurone`)
- **Username** and **Password**: WebDAV credentials

Tested servers: Nextcloud, ownCloud, Synology DSM.

{{< hint info >}}
For Nextcloud, the URL follows the format `https://your-instance/remote.php/dav/files/YOUR_LOGIN/`.
{{< /hint >}}

### Local folder

Backup to a folder accessible from the browser (USB drive, external disk, synced folder).

- Uses the File System Access API (Chrome and Edge only)
- The browser requests folder access permission **each session**
- The folder must be re-selected after each browser restart

{{< hint warning >}}
The **local folder** backend is not available in Firefox.
{{< /hint >}}

{{< hint info >}}
After a browser restart, the local folder access permission is lost (the handle is not kept permanently). The plugin tries to restore it automatically; if it can't, a **Reconnect the folder** button appears in the backup and restore windows. Clicking **Back up** also offers to re-select the folder directly.
{{< /hint >}}

## Step 2 --- Connection test

After entering credentials, click **Test connection**. The test verifies:

- Server accessibility
- Credential validity
- Read and write permissions

If the test fails, an error message indicates the cause (invalid credentials, CORS error, timeout, etc.).

{{< hint danger >}}
If the URL uses HTTP (not HTTPS), a warning indicates that credentials will be sent in cleartext. Always use HTTPS in production.
{{< /hint >}}

## Step 3 --- Encryption

Two encryption modes are available:

### ZeroNeurone encryption (DEK mode --- recommended)

If ZeroNeurone encryption is active in your session:

- Backups use the ZN session key (DEK)
- **No additional password** to remember
- Backup is only possible when the session is unlocked
- If the session is locked, automatic backup pauses and resumes on unlock

### Vault password (standalone mode)

If ZeroNeurone encryption is not active, or if you prefer a dedicated password:

- Set a password (minimum 8 characters)
- The password is derived into an encryption key via PBKDF2-SHA256 (600,000 iterations)
- This password is **essential** to restore your backups --- keep it safe

{{< hint danger >}}
If you lose your vault password in standalone mode, your existing backups are **permanently inaccessible**. There is no recovery mechanism. You can, however, start over with a fresh vault and a new password (see below).
{{< /hint >}}

### Forgot password --- reset the vault

If you have lost your vault password, you can recreate an empty vault to resume backups with a new password. The old backups are **not recoverable** and will be deleted.

1. Open the configuration and go to step 3 (Encryption)
2. Click **Forgot password? Reset the vault**
3. Enter and confirm a **new password** (minimum 8 characters)
4. Click **Reset and save**

The operation wipes the entire remote vault (index, manifests and encrypted objects), resets the local backup state, then derives a new key from the new password. Subsequent backups start from scratch.

{{< hint danger >}}
Resetting is **irreversible**. All existing backups are permanently deleted from the remote storage. Only use this option if the password is genuinely lost.
{{< /hint >}}

### Additional options

- **Automatic backup**: enables periodic background backup (see [Automatic backup]({{< relref "features/auto-backup" >}}))
- **Interval**: delay between automatic backups (default 60 minutes, minimum 15 minutes)

## Modifying the configuration

To modify the configuration after initial setup:

1. Click the Vault badge in a dossier's header
2. In the modal, click the gear icon
3. The wizard opens with current values pre-filled

{{< hint info >}}
When modifying, the vault password (standalone mode) is not displayed. Leave the field empty to keep the current password.
{{< /hint >}}
