---
title: "Sécurité"
weight: 3
---

# Sécurité

VaultNeurone est conçu selon le principe **zéro confiance** : le serveur de stockage ne voit jamais vos données en clair.

## Architecture de chiffrement

Tout le chiffrement est effectué localement dans le navigateur via l'API Web Crypto (`crypto.subtle`). Aucune bibliothèque cryptographique externe n'est utilisée.

### Algorithmes

| Opération | Algorithme | Paramètres |
|---|---|---|
| Chiffrement des chunks | AES-256-GCM | IV 12 octets, tag 16 octets |
| Dérivation du mot de passe (standalone) | PBKDF2-SHA256 | 600 000 itérations, sel 16 octets |
| Empreinte des chunks | SHA-256 | --- |
| Chiffrement de session (DEK) | AES-256-GCM | Via l'API ZeroNeurone |

### Format d'un chunk chiffré

```
[0x56 0x4E]  magic "VN" (2 octets)
[0x01]       version (1 octet)
[0x00]       reserve (1 octet)
[12 octets]  IV (nonce)
[variable]   texte chiffre AES-256-GCM
[16 octets]  tag d'authentification GCM
```

Chaque chunk est chiffré indépendamment avec son propre IV aléatoire.

## Deux modes de chiffrement

### Mode DEK (recommandé)

Le mode DEK utilise la clé de session ZeroNeurone :

- Pas de mot de passe supplémentaire à gérer
- La sauvegarde est bloquée quand la session est verrouilée
- Le scheduler se met en pause automatiquement et reprend au déverrouillage
- La clé de session n'est **jamais** stockée de manière persistante

### Mode standalone

Le mode standalone dérive une clé propre à VaultNeurone :

- Le mot de passe est dérivé via PBKDF2-SHA256 (600 000 itérations) en une clé VEK (Vault Encryption Key)
- La VEK est conservée en mémoire uniquement tant que le vault est "ouvert"
- La VEK n'est **jamais** stockée sur disque, dans localStorage, ni dans IndexedDB

## Ce qui est chiffré

| Donnée | Chiffré ? |
|---|---|
| Chaque chunk de données | Oui (AES-256-GCM) |
| Manifeste de snapshot (`manifest.enc`) | Oui |
| Index distant (`index.enc`) | Oui |
| Identifiants stockés dans pluginData | Oui (via le middleware de chiffrement ZN si actif) |

## Ce qui n'est PAS chiffré

| Donnée | Pourquoi |
|---|---|
| Noms des chunks sur le backend | Ce sont des empreintes SHA-256 (opaques mais pas chiffrées) |
| Tailles des chunks | Visible par le backend de stockage |
| Structure de la configuration locale | Stockée dans pluginData (chiffré si le chiffrement ZN est actif) |

## Où sont les données ?

| Donnée | Stockage | Chiffré ? |
|---|---|---|
| Configuration vault | pluginData (IndexedDB ZN) | Oui, si chiffrement ZN actif |
| Identifiants (clés S3, mot de passe WebDAV) | pluginData (IndexedDB ZN) | Oui, si chiffrement ZN actif |
| État de sauvegarde par dossier | pluginData (IndexedDB ZN) | Oui, si chiffrement ZN actif |
| Chunks de sauvegarde | Backend distant (S3, WebDAV, FS) | Oui, toujours (AES-256-GCM) |
| Index des dossiers sauvegardés | Backend distant | Oui, toujours |
| Manifestes de snapshots | Backend distant | Oui, toujours |
| Mot de passe vault (standalone) | Mémoire navigateur uniquement | N/A (jamais persisté) |
| Clé VEK / DEK | Mémoire navigateur uniquement | N/A (jamais persistée) |

## Bonnes pratiques

{{< hint warning >}}
- **Mot de passe vault** : en mode standalone, conservez votre mot de passe vault en lieu sûr. Sa perte rend les sauvegardes définitivement inaccessibles.
- **HTTPS obligatoire** : utilisez toujours HTTPS pour les backends S3 et WebDAV. Une connexion HTTP expose les identifiants.
- **Pas de partage d'identifiants** : les clés S3 et mots de passe WebDAV ont un accès direct aux sauvegardes chiffrées.
- **Chiffrement ZN** : activez le chiffrement ZeroNeurone pour protéger également la configuration locale (identifiants stockés dans pluginData).
{{< /hint >}}
