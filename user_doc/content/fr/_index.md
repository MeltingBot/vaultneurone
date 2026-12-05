---
title: "Documentation VaultNeurone"
type: docs
---

# VaultNeurone

**Vos enquêtes, chiffrées, sauvegardées, sous votre contrôle.**

VaultNeurone est un plugin de sauvegarde chiffrée pour [ZeroNeurone](https://zeroneurone.com). Il sauvegarde vos dossiers d'investigation vers un stockage de votre choix, sans jamais exposer vos données en clair.

## Philosophie

- **Zéro confiance sur le serveur** --- les données sont chiffrées (AES-256-GCM) avant de quitter le navigateur. Le serveur de stockage ne voit que des blobs opaques.
- **BYOS (Bring Your Own Storage)** --- vous choisissez le backend : S3 compatible, WebDAV ou dossier local. Aucune infrastructure hébergée par l'éditeur.
- **Explicite par défaut** --- la première sauvegarde est toujours manuelle. La sauvegarde automatique est optionnelle.

## Fonctionnalités

| Fonctionnalité | Description |
|---|---|
| [Sauvegarde]({{< relref "features/backup" >}}) | Sauvegarde complète d'un dossier |
| [Restauration]({{< relref "features/restore" >}}) | Restaurer un dossier depuis un point de restauration |
| [Sauvegarde automatique]({{< relref "features/auto-backup" >}}) | Sauvegarde périodique en arrière-plan |
| [Rétention]({{< relref "features/retention" >}}) | Nettoyage automatique des anciens snapshots |

## Backends supportés

| Backend | Type | Avantage |
|---|---|---|
| **S3 compatible** | Cloud | OVH, Scaleway, AWS, MinIO, Backblaze B2 |
| **WebDAV** | Cloud / Self-hosted | Nextcloud, ownCloud, Synology |
| **Dossier local** | Local | Clé USB, disque externe, dossier synchronisé |

## Démarrage rapide

1. [Installez VaultNeurone]({{< relref "getting-started/installation" >}})
2. [Configurez le stockage et le chiffrement]({{< relref "getting-started/configuration" >}})
3. Ouvrez un dossier, cliquez sur le badge Vault dans l'en-tête et cliquez **Sauvegarder**
