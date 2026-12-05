---
title: "Sauvegarde automatique"
weight: 3
---

# Sauvegarde automatique

La sauvegarde automatique surveille vos dossiers en arrière-plan et déclenche une sauvegarde quand des modifications sont détectées.

## Activation

1. Ouvrez la [configuration VaultNeurone]({{< relref "getting-started/configuration" >}})
2. À l'étape 3, activez **Sauvegarde automatique**
3. Définissez l'intervalle souhaité (par défaut 60 minutes, minimum 15 minutes)

## Fonctionnement

Le scheduler s'exécute en arrière-plan tant que l'onglet ZeroNeurone est actif :

1. **Détection** : à chaque intervalle, le scheduler compare la date de modification du dossier avec celle de la dernière sauvegarde
2. **Déclenchement** : si des modifications sont détectées, une sauvegarde est lancée
3. **Notification** : un message confirme la sauvegarde ou signale une erreur

Le scheduler réagit aussi aux événements de modification de dossier en temps réel (avec un debounce de 30 secondes) pour détecter les changements au plus vite.

### Pause automatique

La sauvegarde automatique se met en pause dans les cas suivants :

- **Onglet en arrière-plan** : le scheduler s'arrête quand l'onglet n'est pas visible
- **Session verrouillée** : en mode DEK, si la session ZeroNeurone est verrouillée, le scheduler attend le déverrouillage
- **Coffre verrouillé** : en mode standalone, la clé de chiffrement n'est gardée qu'en mémoire. Après un rechargement de la page, le coffre est verrouillé et le scheduler attend que vous le déverrouilliez (en saisissant votre mot de passe vault lors d'une sauvegarde, d'une restauration ou de l'ouverture de la configuration)

Le scheduler reprend automatiquement quand la condition de pause disparaît, sans rechargement.

### Indicateur d'attente de déverrouillage

En mode standalone, si la sauvegarde automatique est activée mais que le coffre est verrouillé, le badge Vault dans l'en-tête affiche un cadenas orange. Son infobulle indique : *Sauvegarde auto en attente : déverrouillez le vault pour la reprendre*. Le badge disparaît dès que vous déverrouillez le coffre.

## Parcours des dossiers

À chaque cycle, le scheduler parcourt **tous les dossiers** de l'installation et sauvegarde ceux qui ont été modifiés. Les sauvegardes s'exécutent séquentiellement (un dossier à la fois) pour éviter de surcharger le réseau.

## Bonnes pratiques

- **Intervalle** : 60 minutes est un bon compromis. Un intervalle trop court génère des snapshots fréquents et consomme du quota de stockage.
- **Mode DEK** : en mode DEK, pensez à déverrouiller la session en début de journée pour que le scheduler puisse fonctionner.
