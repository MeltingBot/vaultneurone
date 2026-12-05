---
title: "Features"
weight: 2
bookCollapseSection: true
---

# Features

VaultNeurone offers four complementary modules for backing up and restoring your investigation dossiers.

| Module | Access | Description |
|---|---|---|
| [Backup]({{< relref "features/backup" >}}) | Header badge / `Ctrl+Shift+S` | Manual or global backup |
| [Restore]({{< relref "features/restore" >}}) | Home page / Header badge | Restore from a restore point |
| [Automatic backup]({{< relref "features/auto-backup" >}}) | Configuration | Periodic background backup |
| [Retention]({{< relref "features/retention" >}}) | Automatic | Old snapshot cleanup |

## Interface

VaultNeurone integrates with ZeroNeurone through several touchpoints:

- **Home card**: plugin card in the Extensions section, with the Configure button
- **Header badge**: color-coded status indicator in each dossier's header --- clicking it opens the backup modal
- **Home page**: **Restore from vault** button (always visible) and **Backup all** button (visible on the dossier list view)
- **Context menu**: **Backup** option in the canvas context menu
- **Keyboard shortcut**: `Ctrl+Shift+S` to back up the current dossier

### Badge color codes

| Color | Meaning |
|---|---|
| Green | Backup up to date |
| Orange (animated) | Backup in progress |
| Orange (dot) | Unsaved changes |
| Red | Backup error |
| Grey | Not configured |
