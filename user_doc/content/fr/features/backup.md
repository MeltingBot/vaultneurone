---
title: "Sauvegarde"
weight: 1
---

# Sauvegarde

VaultNeurone sauvegarde vos dossiers d'investigation sous forme de snapshots chiffrés vers le backend de votre choix.

## Sauvegarde manuelle

### Sauvegarder le dossier courant

1. Ouvrez un dossier dans ZeroNeurone
2. Cliquez sur le **badge Vault** dans l'en-tête (ou utilisez `Ctrl+Shift+S`)
3. Dans la modale, cliquez **Sauvegarder**
4. La progression s'affiche en temps réel (export, chiffrement, envoi)
5. Un message de confirmation apparaît à la fin

Vous pouvez aussi lancer la sauvegarde depuis le **menu contextuel** du canvas (clic droit > **Sauvegarder**).

### Sauvegarder tous les dossiers

1. Sur la page d'accueil (vue dossiers), cliquez **Tout sauvegarder**
2. La modale affiche la liste des dossiers avec leur état :
   - Dossiers modifiés depuis la dernière sauvegarde
   - Dossiers jamais sauvegardés
   - Dossiers déjà à jour (ignorés)
3. La sauvegarde s'exécute séquentiellement, dossier par dossier
4. Un bilan s'affiche à la fin (succès, erreurs, ignorés)

### Nettoyer les orphelins

Dans la modale **Tout sauvegarder**, l'action **Nettoyer les orphelins** supprime
du backend les objets qui ne sont plus référencés par aucun point de
restauration. Ces orphelins peuvent apparaître après une sauvegarde interrompue
(objets téléversés mais manifeste jamais écrit). L'opération est sans risque :
elle ne touche que des données déjà non référencées. VaultNeurone lance aussi un
nettoyage ciblé au démarrage pour les dossiers dont la dernière sauvegarde avait
échoué.

## Sauvegarde incrémentale

VaultNeurone ne renvoie que ce qui a changé. Chaque fichier de l'archive
d'export est identifié par l'empreinte SHA-256 de son contenu et stocké une
seule fois sur le backend (stockage adressé par contenu). Concrètement :

- Un dossier **inchangé** depuis la dernière sauvegarde n'envoie **aucun** objet.
- Si un seul élément ou asset change, **seul** l'objet correspondant est renvoyé.
- Les objets identiques sont partagés entre points de restauration (dedup).

Chaque point de restauration reste **autonome** : il liste l'ensemble complet de
ses fichiers, sans dépendre des sauvegardes précédentes pour être restauré.

## Processus technique

Chaque sauvegarde suit ces étapes :

1. **Export** : le dossier est exporté via l'API ZeroNeurone (éléments, liens, assets, métadonnées) sous forme d'archive ZIP
2. **Analyse** : l'archive est découpée par entrée ; chaque entrée reçoit une empreinte SHA-256 de son contenu
3. **Sélection** : seules les entrées absentes du backend sont retenues pour l'envoi
4. **Chiffrement** : chaque objet retenu est chiffré individuellement (AES-256-GCM)
5. **Envoi** : les objets sont envoyés en parallèle (3 simultanés maximum), avec retry exponentiel
6. **Manifeste** : un manifeste chiffré décrit le snapshot (jeu complet de fichiers, empreinte et taille du blob, horodatage, statistiques)
7. **Index** : l'index distant est mis à jour pour référencer le nouveau snapshot

{{< hint info >}}
Les écritures du manifeste et de l'index sont protégées contre les accès
concurrents (deux onglets, deux machines, ou une sauvegarde en cours pendant une
suppression) : chaque écriture fusionne sur la dernière version connue.
{{< /hint >}}

## Modale de sauvegarde

En cliquant sur le badge Vault dans l'en-tête, la modale affiche pour le dossier courant :

- **État** : dernière sauvegarde, modifications non sauvegardées, ou non configuré
- **Bouton Sauvegarder** : lance une sauvegarde manuelle
- **Bouton Restaurer** : bascule vers la modale de restauration
- **Points de restauration** : liste des snapshots disponibles avec leur date et taille
- **Suppression** : possibilité de supprimer des snapshots individuels

En mode standalone, le mot de passe vault est demandé avant la sauvegarde si le vault n'est pas encore déverrouillé.

{{< hint info >}}
Pendant une sauvegarde, vous pouvez continuer à travailler normalement --- la sauvegarde s'exécute en arrière-plan.
{{< /hint >}}

## Erreurs courantes

| Erreur | Cause | Solution |
|---|---|---|
| Identifiants invalides | Clé S3 ou mot de passe WebDAV incorrect | Vérifier la configuration |
| Erreur CORS | Bucket S3 sans configuration CORS | Ajouter les headers CORS au bucket |
| Espace insuffisant | Quota de stockage dépassé | Libérer de l'espace ou augmenter le quota |
| Session verrouillée | Mode DEK, session ZN verrouillée | Déverrouiller la session ZeroNeurone |
| Délai dépassé | Serveur lent ou réseau instable | Réessayer, vérifier la connexion |

Chaque opération est retentée automatiquement jusqu'à 3 fois avec un délai exponentiel avant de signaler l'erreur.
