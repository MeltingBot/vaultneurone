---
title: "Fonctionnalités"
weight: 2
bookCollapseSection: true
---

# Fonctionnalités

VaultNeurone propose quatre modules complémentaires pour la sauvegarde et la restauration de vos dossiers d'investigation.

| Module | Accès | Description |
|---|---|---|
| [Sauvegarde]({{< relref "features/backup" >}}) | Badge en-tête / `Ctrl+Shift+S` | Sauvegarde manuelle ou globale |
| [Restauration]({{< relref "features/restore" >}}) | Page d'accueil / Badge en-tête | Restaurer depuis un point de restauration |
| [Sauvegarde automatique]({{< relref "features/auto-backup" >}}) | Configuration | Sauvegarde périodique en arrière-plan |
| [Rétention]({{< relref "features/retention" >}}) | Automatique | Nettoyage des anciens snapshots |

## Interface

VaultNeurone s'intègre à ZeroNeurone via plusieurs points :

- **Carte d'accueil** : carte plugin dans la section Extensions, avec le bouton Configurer
- **Badge d'en-tête** : indicateur d'état coloré dans l'en-tête de chaque dossier --- un clic ouvre la modale de sauvegarde
- **Page d'accueil** : bouton **Restaurer depuis le vault** (toujours visible) et bouton **Tout sauvegarder** (visible sur la vue dossiers)
- **Menu contextuel** : option **Sauvegarder** dans le menu contextuel du canvas
- **Raccourci clavier** : `Ctrl+Shift+S` pour sauvegarder le dossier courant

### Codes couleur du badge

| Couleur | Signification |
|---|---|
| Vert | Sauvegarde à jour |
| Orange (animé) | Sauvegarde en cours |
| Orange (point) | Modifications non sauvegardées |
| Rouge | Erreur de sauvegarde |
| Gris | Non configuré |
