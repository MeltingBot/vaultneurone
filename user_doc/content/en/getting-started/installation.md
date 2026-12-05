---
title: "Installation"
weight: 1
---

# Installation

## Prerequisites

- **ZeroNeurone** version 2.15.4 or higher
- A modern browser (Chrome, Edge, Safari)
- For the **local folder** backend: Chrome or Edge (File System Access API required --- not available in Firefox)

## Installing the plugin

### External plugin mode (recommended)

1. Download the `vaultneurone.js` file
2. Place it in the `plugins/` folder of your ZeroNeurone installation (next to `index.html`)
3. Edit the `plugins/manifest.json` file to add the entry:

```json
{
  "plugins": [
    {
      "id": "vaultneurone",
      "file": "vaultneurone.js",
      "name": "VaultNeurone",
      "description": "Encrypted dossier backup"
    }
  ]
}
```

4. Reload the page

The plugin is immediately active. A **Vault** card appears on the home page, in the **Extensions** section.

### Workspace mode (developers)

If you have access to the monorepo:

```bash
# From the monorepo root
npm install
npm run dev
```

VaultNeurone loads automatically when ZeroNeurone starts in development mode.

## Verification

After installation, you should see:

- The **Vault** card in the Extensions section of the home page, with a **Configure** button
- A status badge in the header of each dossier (grey = not configured)
- The application works normally even with the plugin present --- as long as the vault is not configured, no backup operation is triggered

## Uninstallation

To remove VaultNeurone:

1. Delete the `vaultneurone.js` file from the `plugins/` folder
2. Remove the corresponding entry from `plugins/manifest.json`
3. Reload the page

{{< hint info >}}
ZeroNeurone works identically with or without VaultNeurone. Remote backups remain intact on your storage and can be restored by reinstalling the plugin.
{{< /hint >}}
