# VaultNeurone

Plugin libre pour [ZeroNeurone](https://zeroneurone.com) fournissant la sauvegarde et restauration chiffree des dossiers d'enquete.

## Principes

- **Zero trust** : chiffrement AES-256-GCM cote client avant tout envoi. Le serveur ne voit que des blobs opaques.
- **BYOS (Bring Your Own Storage)** : l'analyste choisit son backend (S3, WebDAV, dossier local).
- **Explicite par defaut** : la premiere sauvegarde est toujours manuelle. L'automatique est opt-in.

## Fonctionnalites

- Sauvegarde incrementale par deduplication content-addressed : seuls les
  fichiers nouveaux ou modifies sont chiffres et envoyes
- Restauration unitaire ou globale, avec verification d'integrite (empreinte
  par objet + checksum du blob)
- Gestion des conflits (ecrasement avec conservation de l'ID, copie)
- Chiffrement standalone (mot de passe vault) ou via cle de session ZN (mode DEK)
- Ecritures concurrentes sures (index et manifeste en concurrence optimiste)
- Reparation du vault (nettoyage des objets orphelins)
- Backends : S3-compatible (OVH, Scaleway, AWS, MinIO, Backblaze B2), WebDAV
  (Nextcloud, ownCloud, Synology), dossier local
- Interface i18n (FR/EN)

## Stack technique

| Composant | Technologie |
|-----------|-------------|
| Chiffrement | Web Crypto API (AES-256-GCM, PBKDF2-SHA256) |
| Stockage | S3 (@aws-sdk/client-s3), WebDAV, File System Access API |
| Archive | ZIP par entree (JSZip), objets content-addressed (SHA-256) |
| Transfert | Upload/download parallele (3 max), retry exponentiel |
| Build | Vite (library mode, ES module) |

## Developpement

```bash
# Build plugin (dev, sans minification)
npm run build:dev

# Build production
npm run build

# Watch mode
npm run dev:watch

# Type check
npm run typecheck

# Deploy vers ZN
npm run deploy
```

## Deploiement

1. `npm run build`
2. Copier `dist-plugin/vaultneurone.js` dans `zeroneurone/plugins/`
3. Relancer ZeroNeurone

## Licence

VaultNeurone est distribué sous la [Licence publique de l'Union européenne (EUPL) v. 1.2](LICENSE). Copyright (c) 2026 Yann Pilpré.

ZeroNeurone est sous licence EUPL-1.2 depuis la version 3.0 ; les versions 2.x et antérieures restent sous licence MIT.
