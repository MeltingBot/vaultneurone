---
title: "Configuration"
weight: 2
---

# Configuration

La configuration se fait en 3 étapes via l'assistant de configuration : choix du backend, identifiants, et mode de chiffrement.

## Accéder à la configuration

1. Sur la page d'accueil, cliquez **Configurer** sur la carte Vault
2. Ou depuis un dossier, cliquez sur le badge Vault dans l'en-tête puis **Configurer**

## Étape 1 --- Choix du backend

Trois backends sont disponibles :

### S3 compatible (recommandé)

Le mode le plus polyvalent. Compatible avec la plupart des fournisseurs de stockage objet.

Fournisseurs testés :

| Fournisseur | Endpoint | Région |
|---|---|---|
| OVH Object Storage | `https://s3.gra.io.cloud.ovh.net` | `gra` |
| Scaleway | `https://s3.fr-par.scw.cloud` | `fr-par` |
| AWS S3 | `https://s3.eu-west-3.amazonaws.com` | `eu-west-3` |
| MinIO (self-hosted) | `http://localhost:9000` | `us-east-1` |
| Backblaze B2 | `https://s3.us-west-004.backblazeb2.com` | `us-west-004` |

Paramètres à renseigner :

- **Endpoint** : URL du service S3
- **Région** : code de la région
- **Bucket** : nom du bucket (doit exister au préalable)
- **Préfixe** : sous-dossier dans le bucket (par défaut `vaultneurone/`)
- **Access Key ID** et **Secret Access Key** : identifiants d'accès

{{< hint warning >}}
Le bucket doit avoir une configuration CORS autorisant les requêtes depuis votre navigateur. Consultez la documentation de votre fournisseur pour configurer les headers `Access-Control-Allow-Origin`, `Access-Control-Allow-Methods` et `Access-Control-Allow-Headers`.
{{< /hint >}}

### WebDAV

Compatible avec les serveurs WebDAV standard.

- **URL du serveur** : URL complète du endpoint WebDAV (ex: `https://cloud.example.com/remote.php/dav/files/user/`)
- **Sous-dossier** : répertoire de destination (ex: `vaultneurone`)
- **Nom d'utilisateur** et **Mot de passe** : identifiants WebDAV

Serveurs testés : Nextcloud, ownCloud, Synology DSM.

{{< hint info >}}
Pour Nextcloud, l'URL suit le format `https://votre-instance/remote.php/dav/files/VOTRE_LOGIN/`.
{{< /hint >}}

### Dossier local

Sauvegarde vers un dossier accessible depuis le navigateur (clé USB, disque externe, dossier synchronisé).

- Utilise l'API File System Access (Chrome et Edge uniquement)
- Le navigateur demande la permission d'accès au dossier **à chaque session**
- Le dossier doit être re-sélectionné après chaque redémarrage du navigateur

{{< hint warning >}}
Le backend **dossier local** n'est pas disponible dans Firefox.
{{< /hint >}}

{{< hint info >}}
Après un redémarrage du navigateur, l'autorisation d'accès au dossier local est perdue (le handle n'est pas conservé de façon permanente). Le plugin tente de la restaurer automatiquement ; si ce n'est pas possible, un bouton **Reconnecter le dossier** apparaît dans les fenêtres de sauvegarde et de restauration. Cliquer sur **Sauvegarder** propose aussi directement de re-sélectionner le dossier.
{{< /hint >}}

## Étape 2 --- Test de connexion

Après avoir saisi les identifiants, cliquez **Tester la connexion**. Le test vérifie :

- L'accessibilité du serveur
- La validité des identifiants
- Les permissions en lecture et écriture

Si le test échoue, un message d'erreur indique la cause (identifiants invalides, erreur CORS, timeout, etc.).

{{< hint danger >}}
Si l'URL utilise HTTP (et non HTTPS), un avertissement indique que les identifiants seront transmis en clair. Utilisez toujours HTTPS en production.
{{< /hint >}}

## Étape 3 --- Chiffrement

Deux modes de chiffrement sont disponibles :

### Chiffrement ZeroNeurone (mode DEK --- recommandé)

Si le chiffrement ZeroNeurone est actif dans votre session :

- Les sauvegardes utilisent la clé de session ZN (DEK)
- **Aucun mot de passe supplémentaire** à retenir
- La sauvegarde n'est possible que quand la session est déverrouillée
- Si la session est verrouillée, la sauvegarde automatique se met en pause et reprend au déverrouillage

### Mot de passe vault (mode standalone)

Si le chiffrement ZeroNeurone n'est pas actif, ou si vous préférez un mot de passe dédié :

- Définissez un mot de passe (minimum 8 caractères)
- Le mot de passe est dérivé en clé de chiffrement via PBKDF2-SHA256 (600 000 itérations)
- Ce mot de passe est **indispensable** pour restaurer vos sauvegardes --- conservez-le précieusement

{{< hint danger >}}
Si vous perdez votre mot de passe vault en mode standalone, vos sauvegardes existantes sont **définitivement inaccessibles**. Il n'existe aucun mécanisme de récupération. Vous pouvez toutefois repartir sur un coffre vierge avec un nouveau mot de passe (voir ci-dessous).
{{< /hint >}}

### Mot de passe oublié --- réinitialiser le coffre

Si vous avez perdu votre mot de passe vault, vous pouvez recréer un coffre vierge afin de reprendre des sauvegardes avec un nouveau mot de passe. Les anciennes sauvegardes ne sont **pas récupérables** et seront supprimées.

1. Ouvrez la configuration et allez à l'étape 3 (Chiffrement)
2. Cliquez sur **Mot de passe oublié ? Réinitialiser le coffre**
3. Saisissez et confirmez un **nouveau mot de passe** (minimum 8 caractères)
4. Cliquez sur **Réinitialiser et enregistrer**

L'opération purge l'intégralité du coffre distant (index, manifestes et objets chiffrés), réinitialise l'état de sauvegarde local, puis génère une nouvelle clé à partir du nouveau mot de passe. Les prochaines sauvegardes repartent de zéro.

{{< hint danger >}}
La réinitialisation est **irréversible**. Toutes les sauvegardes existantes sont définitivement supprimées du stockage distant. N'utilisez cette option que si le mot de passe est réellement perdu.
{{< /hint >}}

### Options supplémentaires

- **Sauvegarde automatique** : active la sauvegarde périodique en arrière-plan (voir [Sauvegarde automatique]({{< relref "features/auto-backup" >}}))
- **Intervalle** : délai entre deux sauvegardes automatiques (par défaut 60 minutes, minimum 15 minutes)

## Modifier la configuration

Pour modifier la configuration après la première mise en place :

1. Cliquez sur le badge Vault dans l'en-tête d'un dossier
2. Dans la modale, cliquez sur l'icône d'engrenage
3. L'assistant s'ouvre avec les valeurs actuelles pré-remplies

{{< hint info >}}
Lors de la modification, le mot de passe vault (mode standalone) n'est pas affiché. Laissez le champ vide pour conserver le mot de passe actuel.
{{< /hint >}}
