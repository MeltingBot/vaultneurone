---
title: "Installation"
weight: 1
---

# Installation

## Prérequis

- **ZeroNeurone** version 2.15.4 ou supérieure
- Un navigateur moderne (Chrome, Edge, Safari)
- Pour le backend **dossier local** : Chrome ou Edge (File System Access API requise --- non disponible dans Firefox)

## Installation du plugin

### Mode plugin externe (recommandé)

1. Téléchargez le fichier `vaultneurone.js`
2. Placez-le dans le dossier `plugins/` de votre installation ZeroNeurone (à côté de `index.html`)
3. Éditez le fichier `plugins/manifest.json` pour ajouter l'entrée :

```json
{
  "plugins": [
    {
      "id": "vaultneurone",
      "file": "vaultneurone.js",
      "name": "VaultNeurone",
      "description": "Sauvegarde chiffrée des dossiers"
    }
  ]
}
```

4. Rechargez la page

Le plugin est immédiatement actif. Une carte **Vault** apparaît dans la page d'accueil, section **Extensions**.

### Mode workspace (développeurs)

Si vous avez accès au monorepo :

```bash
# Depuis la racine du monorepo
npm install
npm run dev
```

VaultNeurone se charge automatiquement au démarrage de ZeroNeurone en mode développement.

## Vérification

Après installation, vous devriez voir :

- La carte **Vault** dans la section Extensions de la page d'accueil, avec un bouton **Configurer**
- Un badge d'état dans l'en-tête de chaque dossier (gris = non configuré)
- L'application fonctionne normalement même si le plugin est présent --- tant que le vault n'est pas configuré, aucune opération de sauvegarde n'est déclenchée

## Désinstallation

Pour retirer VaultNeurone :

1. Supprimez le fichier `vaultneurone.js` du dossier `plugins/`
2. Retirez l'entrée correspondante dans `plugins/manifest.json`
3. Rechargez la page

{{< hint info >}}
ZeroNeurone fonctionne identiquement avec ou sans VaultNeurone. Les sauvegardes distantes restent intactes sur votre stockage et peuvent être restaurées en réinstallant le plugin.
{{< /hint >}}
