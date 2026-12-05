---
title: "Automatic backup"
weight: 3
---

# Automatic backup

Automatic backup monitors your dossiers in the background and triggers a backup when changes are detected.

## Activation

1. Open the [VaultNeurone configuration]({{< relref "getting-started/configuration" >}})
2. In step 3, enable **Automatic backup**
3. Set the desired interval (default 60 minutes, minimum 15 minutes)

## How it works

The scheduler runs in the background as long as the ZeroNeurone tab is active:

1. **Detection**: at each interval, the scheduler compares the dossier's modification date with that of the last backup
2. **Trigger**: if changes are detected, a backup is launched
3. **Notification**: a message confirms the backup or reports an error

The scheduler also reacts to dossier modification events in real-time (with a 30-second debounce) to detect changes as quickly as possible.

### Automatic pause

Automatic backup pauses in the following cases:

- **Background tab**: the scheduler stops when the tab is not visible
- **Locked session**: in DEK mode, if the ZeroNeurone session is locked, the scheduler waits for unlock
- **Locked vault**: in standalone mode, the encryption key is kept in memory only. After a page reload, the vault is locked and the scheduler waits until you unlock it (by entering your vault password during a backup, a restore, or when opening the configuration)

The scheduler automatically resumes when the pause condition clears, without a reload.

### Awaiting-unlock indicator

In standalone mode, if automatic backup is enabled but the vault is locked, the Vault badge in the header shows an orange padlock. Its tooltip reads: *Auto-backup paused: unlock the vault to resume*. The badge disappears as soon as you unlock the vault.

## Dossier scanning

At each cycle, the scheduler scans **all dossiers** in the installation and backs up those that have been modified. Backups run sequentially (one dossier at a time) to avoid overloading the network.

## Best practices

- **Interval**: 60 minutes is a good compromise. Too short an interval generates frequent snapshots and consumes storage quota.
- **DEK mode**: in DEK mode, remember to unlock the session at the start of the day so the scheduler can operate.
